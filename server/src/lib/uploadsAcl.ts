// Приватная раздача /uploads/: до этого папка была публичной статикой, и любой,
// узнав ссылку, мог скачать чужое вложение из лички. Теперь запрос обязан нести
// медиа-токен (?t=, см. issueMediaToken) — <img> не умеет Authorization-заголовок,
// поэтому подпись едет в query, — а сам файл отдаётся по правилам ниже.
import type { FastifyReply, FastifyRequest } from 'fastify'
import { prisma } from './prisma'
import { isAdmin, verifyMediaToken } from './auth'
import { banActive } from './ban'
import { canAccessDiscussion } from '../routes/discussions'
import { authorizeChannelAccess } from './channelAccess'
import { blockedIdsFor } from './blocks'

// Разрешение на файл запрашивается на КАЖДУЮ картинку в чате, а внутри — до восьми
// запросов к БД. Кэш на короткий срок убирает эту лавину: положительный ответ живёт
// минуту, отрицательный — десять секунд (чтобы только что добавленный участник не
// ждал минуту). Смена сессии/бан меняют ключ токена, поэтому доступ отзывается сразу.
const ACL_TTL_MS = 60_000
// Производные от членства/дружбы гранты (kick/блок/выход из группы стирают
// membership в ту же секунду) кэшируем короче: после кика старый участник не
// должен дочитывать файлы сообщества минуту (L6, аудит 2026-11-29).
const ACL_GRANT_TTL_MS = 10_000
const ACL_DENY_TTL_MS = 10_000
const ACL_MAX_ENTRIES = 10_000
const aclCache = new Map<string, { allow: boolean; expiresAt: number }>()
const aclInflight = new Map<string, Promise<boolean>>()

function remember<T extends { expiresAt: number }>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) map.delete(map.keys().next().value as string)
}

async function canViewUploadCached(user: { id: string; isGlobalAdmin: boolean }, filename: string): Promise<boolean> {
  const key = `${user.id}:${filename}`
  const hit = aclCache.get(key)
  if (hit && hit.expiresAt > Date.now()) return hit.allow
  const inflight = aclInflight.get(key)
  if (inflight) return inflight
  const pending = resolveUploadAccess(user, filename)
    .then(({ allow, cacheable, ttlMs }) => {
      // Отрицательный ответ тоже кэшируем: он опирается на реальные ссылки в БД.
      // «Виден всем, пока не прикреплён» — не кэшируем вовсе.
      if (cacheable || !allow) {
        remember(aclCache, key, {
          allow,
          expiresAt: Date.now() + (allow ? ttlMs : ACL_DENY_TTL_MS)
        }, ACL_MAX_ENTRIES)
      }
      return allow
    })
    .finally(() => { aclInflight.delete(key) })
  aclInflight.set(key, pending)
  return pending
}

// Может ли пользователь смотреть файл. Правила по типу ссылки на файл в БД:
//  - вложение лички        → только отправитель и получатель
//  - вложение группового ЛС → только участники группы
//  - вложение канала       → участники сообщества
//  - вложение поста форума → та же проверка, что у самого обсуждения
//  - аватарки/баннеры и ещё не прикреплённые файлы (только что загруженные,
//    сироты до фоновой уборки) → любой вошедший
export async function canViewUpload(user: { id: string; isGlobalAdmin: boolean }, filename: string): Promise<boolean> {
  return (await resolveUploadAccess(user, filename)).allow
}

// cacheable=false — ответ «пока ни к чему не прикреплён, значит виден всем».
// Он меняется в ту же секунду, как файл прикрепляют к личке, поэтому кэшировать
// его нельзя: иначе посторонний ещё минуту видел бы чужое вложение.
// ttlMs — как долго можно верить «allow»: гранты, производные от членства/дружбы,
// живут короче (kick/блок отзываются мгновенно, а кэш раньше держал их минуту).
async function resolveUploadAccess(
  user: { id: string; isGlobalAdmin: boolean },
  filename: string
): Promise<{ allow: boolean; cacheable: boolean; ttlMs: number }> {
  if (isAdmin(user)) return { allow: true, cacheable: true, ttlMs: ACL_TTL_MS }
  const url = `/uploads/${filename}`
  const allowGrant = (): { allow: true; cacheable: true; ttlMs: number } =>
    ({ allow: true, cacheable: true, ttlMs: ACL_GRANT_TTL_MS })

  // «К файлу вообще есть ссылки?» одним запросом. Раньше это выводилось из первых
  // REF_LIMIT строк каждого источника, и 21-я ссылка отнимала доступ у законного
  // получателя. Теперь число ссылок не ограничивает проверку прав.
  const [{ referenced }] = await prisma.$queryRaw<{ referenced: boolean }[]>`
    SELECT (
      EXISTS (SELECT 1 FROM "DirectMessage" WHERE "attachmentUrl" = ${url})
      OR EXISTS (SELECT 1 FROM "GroupDmMessage" WHERE "attachmentUrl" = ${url})
      OR EXISTS (SELECT 1 FROM "Message" WHERE "attachmentUrl" = ${url})
      OR EXISTS (SELECT 1 FROM "Post" WHERE "attachmentUrl" = ${url})
    ) AS referenced
  `
  // Ни одной ссылки в БД: свежезагруженный (ещё не прикреплённый) файл или сирота
  // до фоновой уборки. Имена случайные и никому, кроме загрузившего, не известны.
  if (!referenced) return { allow: true, cacheable: false, ttlMs: ACL_GRANT_TTL_MS }

  // Вложение лички → только отправитель и получатель.
  const dm = await prisma.directMessage.findFirst({
    where: { attachmentUrl: url, OR: [{ senderId: user.id }, { recipientId: user.id }] },
    select: { id: true }
  })
  if (dm) return allowGrant()

  // Групповое ЛС → тот же предикат, что isGroupDmMessageVisible: членство в этой
  // группе, вход до сообщения и отправитель не заблокирован.
  const memberships = await prisma.groupDmMember.findMany({
    where: { userId: user.id },
    select: { groupId: true, joinedAt: true }
  })
  if (memberships.length > 0) {
    const blocked = await blockedIdsFor(user.id)
    const groupMessage = await prisma.groupDmMessage.findFirst({
      where: {
        attachmentUrl: url,
        ...(blocked.length > 0 ? { senderId: { notIn: blocked } } : {}),
        OR: memberships.map((m) => ({ groupId: m.groupId, createdAt: { gte: m.joinedAt } }))
      },
      select: { id: true }
    })
    if (groupMessage) return allowGrant()
  }

  // Канал → authorizeChannelAccess: членство, приватность, роль и онбординг.
  // Ограничиваемся каналами, где пользователь состоит, чтобы не проверять чужие.
  const channelRefs = await prisma.message.findMany({
    where: { attachmentUrl: url, channel: { server: { memberships: { some: { userId: user.id } } } } },
    select: { channelId: true },
    distinct: ['channelId']
  })
  for (const { channelId } of channelRefs) {
    const access = await authorizeChannelAccess(channelId, { userId: user.id, isGlobalAdmin: user.isGlobalAdmin })
    if (access.ok) return allowGrant()
  }

  // Пост форума → та же проверка, что у обсуждения.
  const posts = await prisma.post.findMany({
    where: { attachmentUrl: url },
    select: { discussion: { select: { serverId: true } } }
  })
  for (const serverId of new Set(posts.map((p) => p.discussion.serverId))) {
    if (await canAccessDiscussion(user.id, serverId, false)) return allowGrant()
  }

  // Аватарки и баннеры — «публичный» слой профилей, виден любому вошедшему.
  // Эта ветка открывает доступ безусловно, поэтому порядок проверок сам по себе
  // ничего не защищает: опора на подпись загрузки. Поставить аватаркой чужой файл
  // нельзя (acceptUploadUrl требует HMAC, привязанный к загрузившему), так что
  // чужое вложение из лички в роли аватарки сюда не доходит. Грант не зависит
  // от членства — ему полный TTL.
  const [userAvatar, serverArt, groupAvatar] = await Promise.all([
    prisma.user.findFirst({ where: { avatarUrl: url }, select: { id: true } }),
    prisma.server.findFirst({ where: { OR: [{ avatarUrl: url }, { bannerUrl: url }] }, select: { id: true } }),
    prisma.groupDm.findFirst({ where: { avatarUrl: url }, select: { id: true } })
  ])
  if (userAvatar || serverArt || groupAvatar) return { allow: true, cacheable: true, ttlMs: ACL_TTL_MS }

  // Ссылки есть, но ни одна не даёт доступа.
  return { allow: false, cacheable: true, ttlMs: ACL_GRANT_TTL_MS }
}

// onRequest-хук для статики /uploads/: проверяет медиа-токен (?t=), актуальность
// сессии и права на конкретный файл. Query разбираем из raw.url сами — хук общий
// для всех файлов, полагаться на распарсенный request.query здесь не хотим.
export async function uploadsGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const rawUrl = request.raw.url ?? ''
  const queryStart = rawUrl.indexOf('?')
  const pathname = queryStart === -1 ? rawUrl : rawUrl.slice(0, queryStart)
  const query = new URLSearchParams(queryStart === -1 ? '' : rawUrl.slice(queryStart + 1))

  const token = query.get('t')
  const payload = token ? verifyMediaToken(token) : null
  if (!payload) {
    reply.code(401).send({ error: 'Не авторизован' })
    return
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: {
      id: true,
      isGlobalAdmin: true,
      sessionVersion: true,
      bannedAt: true,
      bannedUntil: true,
      bannedReason: true,
      sessions: { where: { id: payload.sessionId }, select: { id: true } }
    }
  })
  if (!user || user.sessionVersion !== payload.sessionVersion || user.sessions.length === 0) {
    reply.code(401).send({ error: 'Не авторизован' })
    return
  }
  if (banActive(user)) {
    reply.code(403).send({ error: 'Доступ заблокирован' })
    return
  }

  let filename = ''
  try {
    filename = decodeURIComponent(pathname.slice('/uploads/'.length))
  } catch {
    /* битые проценты в url — отдадим 400 ниже */
  }
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    reply.code(400).send({ error: 'Некорректное имя файла' })
    return
  }

  if (!(await canViewUploadCached(user, filename))) {
    reply.code(403).send({ error: 'Нет доступа к файлу' })
  }
}

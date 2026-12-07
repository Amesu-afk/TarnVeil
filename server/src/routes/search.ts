import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userCardSelect } from '../lib/userSelect'
import { blockedIdsFor } from '../lib/blocks'
import { DELETED_USER_ID } from '../lib/accountDeletion'

const MIN_QUERY_LEN = 2
const RESULTS_PER_TYPE = 8
const RESULTS_TOTAL = 8

// SQLite (обычный "sqlite" datasource, без driver adapters/FTS5/ICU) не умеет регистронезависимо
// сравнивать НЕ-ASCII: ни `contains` с `mode:'insensitive'` (типов для sqlite-датасорса под это
// вообще нет), ни встроенные LOWER()/UPPER() в SQLite (они ASCII-only по умолчанию) кириллицу не
// решают. Полноценный юникодный case-fold потребовал бы FTS5 с юникод-токенайзером — отдельная
// инфраструктурная работа. Вместо этого ищем по паре типовых вариантов регистра запроса —
// не идеально, но покрывает частый случай (начало предложения с большой буквы, случайный CapsLock).
function caseVariants(q: string): string[] {
  const lower = q.toLowerCase()
  const capitalized = lower.charAt(0).toUpperCase() + lower.slice(1)
  return [...new Set([q, lower, q.toUpperCase(), capitalized])]
}

export async function searchRoutes(app: FastifyInstance) {
  // Поиск по постам форума и заголовкам обсуждений (не по сообщениям каналов — в клиенте
  // нет UI для текстовых каналов, вести результат было бы некуда; не по личке — она может
  // быть E2EE на клиенте, сервер не всегда владеет ключом расшифровки).
  app.get('/search', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const q = ((request.query as { q?: string }).q ?? '').trim().slice(0, 200)
    if (q.length < MIN_QUERY_LEN) return reply.send({ results: [] })

    const admin = isAdmin(user)
    // Одна выборка вместо 1 + 2N запросов: раньше для каждого сообщества отдельно
    // читались сервер и членство. Условия те же, что в canAccessDiscussion.
    const accessibleServerIds = admin
      ? (await prisma.server.findMany({ select: { id: true } })).map((s) => s.id)
      : (
          await prisma.membership.findMany({
            where: { userId: user.userId },
            select: {
              serverId: true,
              role: true,
              rulesAccepted: true,
              server: { select: { onboardingEnabled: true, ownerId: true } }
            }
          })
        )
          .filter((m) =>
            m.server.ownerId === user.userId ||
            m.role === 'admin' ||
            m.role === 'moderator' ||
            !m.server.onboardingEnabled ||
            m.rulesAccepted
          )
          .map((m) => m.serverId)
    if (accessibleServerIds.length === 0) return reply.send({ results: [] })

    const variants = caseVariants(q)
    const blockedIds = await blockedIdsFor(user.userId)
    const [posts, discussions] = await Promise.all([
      prisma.post.findMany({
        where: {
          discussion: { serverId: { in: accessibleServerIds } },
          authorId: { notIn: blockedIds },
          OR: variants.map((v) => ({ content: { contains: v } }))
        },
        orderBy: { createdAt: 'desc' },
        take: RESULTS_PER_TYPE,
        select: {
          id: true,
          content: true,
          createdAt: true,
          discussionId: true,
          discussion: { select: { serverId: true, server: { select: { name: true } } } }
        }
      }),
      prisma.discussion.findMany({
        where: {
          serverId: { in: accessibleServerIds },
          authorId: { notIn: blockedIds },
          OR: variants.map((v) => ({ title: { contains: v } }))
        },
        orderBy: { updatedAt: 'desc' },
        take: RESULTS_PER_TYPE,
        select: { id: true, title: true, serverId: true, updatedAt: true, server: { select: { name: true } } }
      })
    ])

    const results = [
      ...posts.map((p) => ({
        kind: 'post' as const,
        id: p.id,
        serverId: p.discussion.serverId,
        serverName: p.discussion.server.name,
        discussionId: p.discussionId,
        text: p.content.slice(0, 160),
        at: p.createdAt
      })),
      ...discussions.map((d) => ({
        kind: 'discussion' as const,
        id: d.id,
        serverId: d.serverId,
        serverName: d.server.name,
        discussionId: d.id,
        text: d.title,
        at: d.updatedAt
      }))
    ]
      .sort((a, b) => +new Date(b.at) - +new Date(a.at))
      .slice(0, RESULTS_TOTAL)

    return reply.send({ results })
  })

  // Глобальный поиск: ЛЮДИ и ОТКРЫТЫЕ сообщества (isDiscoverable), которых нет «своих».
  // Люди: не сам просящий, не гостевой аккаунт и не тот, кто сейчас под глобальным баном —
  // друзья НЕ исключаются: карточка профиля сама знает статус и предложит «Написать».
  // Сообщества: только открытые и только те, где просящий ещё не участник; закрытые
  // (isDiscoverable=false) в выдачу не попадают вовсе — их находят только по коду.
  app.get('/search/global', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const q = ((request.query as { q?: string }).q ?? '').trim().slice(0, 200)
    if (q.length < MIN_QUERY_LEN) return reply.send({ users: [], servers: [] })

    const now = new Date()
    const variants = caseVariants(q)
    // Логин ищем по usernameLower (он всегда в нижнем регистре, а запрос приводим
    // JS-овым toLowerCase — кириллицу он фолдит честно). Ник, название и описание
    // отдельных колонок в нижнем регистре не имеют: содержит-сравнение БД на
    // C-локали фолдит только ASCII, поэтому ищем по паре типовых вариантов регистра —
    // тот же приём, что и в контентном поиске выше.
    const [users, joined] = await Promise.all([
      prisma.user.findMany({
        where: {
          // Tombstone-аккаунт удалённых пользователей в поиске людей не показываем.
          id: { notIn: [user.userId, DELETED_USER_ID] },
          isGuest: false,
          AND: [
            { OR: [{ bannedAt: null }, { bannedUntil: { lte: now } }] },
            {
              OR: [
                { usernameLower: { contains: q.toLowerCase() } },
                ...variants.map((v) => ({ displayName: { contains: v } }))
              ]
            }
          ]
        },
        orderBy: { username: 'asc' },
        take: RESULTS_PER_TYPE,
        select: userCardSelect
      }),
      prisma.membership.findMany({ where: { userId: user.userId }, select: { serverId: true } })
    ])
    const joinedIds = joined.map((m) => m.serverId)

    const openServers = await prisma.server.findMany({
      where: {
        isDiscoverable: true,
        id: { notIn: joinedIds },
        OR: [
          ...variants.map((v) => ({ name: { contains: v } })),
          ...variants.map((v) => ({ description: { contains: v } }))
        ]
      },
      orderBy: { name: 'asc' },
      take: RESULTS_PER_TYPE,
      select: { id: true, name: true, description: true, avatarUrl: true, _count: { select: { memberships: true } } }
    })

    return reply.send({
      users: users.map((u) => ({ id: u.id, username: u.username, displayName: u.displayName, avatarUrl: u.avatarUrl })),
      servers: openServers.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        avatarUrl: s.avatarUrl,
        memberCount: s._count.memberships
      }))
    })
  })
}

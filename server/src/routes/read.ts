import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { emitToUser } from '../lib/realtime'
import { fetchLinkPreview, linkPreviewCacheKey, type LinkPreviewData } from '../lib/linkPreview'
import { requireActiveUser } from '../lib/requireActiveUser'

const EPOCH = new Date(0)
const PREVIEW_CACHE_TTL = 10 * 60 * 1000
const PREVIEW_TEXT_ONLY_CACHE_TTL = 60 * 1000
const PREVIEW_CACHE_MAX = 500
const previewCache = new Map<string, { expiresAt: number; data: LinkPreviewData }>()
const previewPending = new Map<string, Promise<LinkPreviewData>>()

class PreviewFetchRateLimitError extends Error {
  constructor(readonly retryAfterSec: number) { super('Preview fetch rate limit exceeded') }
}

// Сколько «нового» в обсуждениях сообществ, где я состою.
//
// Отсчёт ведём от МОЕЙ отметки о прочтении, а если её нет — от вступления в сообщество:
// иначе новичок, зайдя в живое сообщество, получил бы сотни «непрочитанных» обсуждений,
// которых никогда не видел и видеть не собирался.
//
// Кандидатов сначала сужаем по Discussion.updatedAt (он «подпрыгивает» на каждый новый
// пост), и только потом считаем посты — так COUNT выполняется по единицам обсуждений,
// а не по всем, что есть в сообществе. LIMIT 200 — потолок ответа: индикатор показывает
// «есть новое и сколько», а не полный реестр.
const DISCUSSION_SCAN_LIMIT = 200

async function unreadDiscussions(
  userId: string
): Promise<Record<string, { serverId: string; title: string; count: number }>> {
  const memberships = await prisma.membership.findMany({
    where: { userId },
    select: { serverId: true, joinedAt: true }
  })
  if (memberships.length === 0) return {}
  const joinedAt = new Map(memberships.map((m) => [m.serverId, m.joinedAt]))

  const states = await prisma.readState.findMany({
    where: { userId, kind: 'discussion' },
    select: { refId: true, lastReadAt: true }
  })
  const lastRead = new Map(states.map((s) => [s.refId, s.lastReadAt]))

  const discussions = await prisma.discussion.findMany({
    where: { serverId: { in: Array.from(joinedAt.keys()) } },
    orderBy: { updatedAt: 'desc' },
    take: DISCUSSION_SCAN_LIMIT,
    select: { id: true, serverId: true, title: true, updatedAt: true }
  })

  // Отсекаем те, где с моей отметки ничего не писали: COUNT по ним всё равно дал бы ноль.
  const candidates = discussions.filter((d) => d.updatedAt > (lastRead.get(d.id) ?? joinedAt.get(d.serverId) ?? EPOCH))
  if (candidates.length === 0) return {}

  // Один агрегирующий запрос вместо COUNT на каждое обсуждение: до 200 отдельных
  // round-trip в БД на КАЖДЫЙ опрос индикатора — это первое, во что упирается сервер
  // при росте базы. Порог «с какого момента считать» у каждого обсуждения свой, и
  // выразить это одним prisma.count нельзя, поэтому COALESCE прямо в SQL:
  // моя отметка о прочтении → дата вступления в сообщество → эпоха.
  const counts = await prisma.$queryRaw<{ discussionId: string; count: bigint }[]>`
    SELECT p."discussionId" AS "discussionId", count(*) AS count
    FROM "Post" p
    JOIN "Discussion" d ON d.id = p."discussionId"
    JOIN "Membership" m ON m."serverId" = d."serverId" AND m."userId" = ${userId}
    LEFT JOIN "ReadState" r
      ON r."userId" = ${userId} AND r.kind = 'discussion' AND r."refId" = p."discussionId"
    WHERE p."discussionId" IN (${Prisma.join(candidates.map((d) => d.id))})
      AND p."authorId" <> ${userId}
      AND p."createdAt" > COALESCE(r."lastReadAt", m."joinedAt", to_timestamp(0))
    GROUP BY p."discussionId"
  `
  const byId = new Map(candidates.map((d) => [d.id, d]))

  const out: Record<string, { serverId: string; title: string; count: number }> = {}
  for (const row of counts) {
    const d = byId.get(row.discussionId)
    if (!d) continue
    out[d.id] = { serverId: d.serverId, title: d.title, count: Number(row.count) }
  }
  return out
}

// Индикатор непрочитанного с запоминанием между заходами: ReadState хранит «до куда прочитано».
export async function readRoutes(app: FastifyInstance) {
  // Cached cards and already-running fetches are ordinary authenticated reads.
  // Keep the external-crawl budget separate so chat reentry does not exhaust it.
  const checkPreviewFetchLimit = app.createRateLimit({
    max: 30,
    timeWindow: '1 minute',
    keyGenerator: request => `og-preview-fetch:${request.ip}`,
  })
  // Сколько непрочитанного по личным чатам. Текстовых каналов в сообществах нет (там
  // обсуждения со своим счётчиком), поэтому канальную ветку отсюда убрали: она делала
  // COUNT на каждый канал каждого сообщества, а клиент этот кусок ответа выбрасывал.
  app.get('/unread', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    // Личка: ВСЕ, кто когда-либо писал мне (на счётчик влияют только входящие).
    // Раньше собеседники брались из последних 500 сообщений — старый непрочитанный
    // диалог выпадал из счётчиков, если его вытесняла активная переписка.
    // Один запрос вместо «собрать отправителей + COUNT на каждого»: раньше опрос
    // индикатора стоил по round-trip на каждого, кто мне когда-либо писал. Порог у
    // каждого собеседника свой (моя отметка о прочтении), поэтому COALESCE в SQL.
    const rows = await prisma.$queryRaw<{ senderId: string; count: bigint }[]>`
      SELECT dm."senderId" AS "senderId", count(*) AS count
      FROM "DirectMessage" dm
      LEFT JOIN "ReadState" r
        ON r."userId" = ${user.userId} AND r.kind = 'dm' AND r."refId" = dm."senderId"
      WHERE dm."recipientId" = ${user.userId}
        AND dm."createdAt" > COALESCE(r."lastReadAt", to_timestamp(0))
      GROUP BY dm."senderId"
    `

    const dms: Record<string, number> = {}
    for (const row of rows) dms[row.senderId] = Number(row.count)

    return reply.send({ dms, discussions: await unreadDiscussions(user.userId) })
  })

  // Отметить диалог или обсуждение прочитанным «до сейчас»
  app.post('/read', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { kind, refId } = (request.body ?? {}) as { kind?: string; refId?: string }
    if ((kind !== 'dm' && kind !== 'discussion') || !refId)
      return reply.code(400).send({ error: 'Неверные kind/refId' })

    const now = new Date()
    await prisma.readState.upsert({
      where: { userId_kind_refId: { userId: user.userId, kind, refId } },
      update: { lastReadAt: now },
      create: { userId: user.userId, kind, refId, lastReadAt: now }
    })
    // Сообщаем автору, что его сообщения прочитаны (для индикатора «прочитано» — две
    // галочки). refId диалога = id собеседника, чьи сообщения мы только что прочитали.
    // У обсуждения адресата нет: «прочитано» там никому не показывают.
    if (kind === 'dm') emitToUser(refId, 'dm_read', { byUserId: user.userId, at: now.toISOString() })
    return reply.send({ ok: true })
  })

  // Получить OpenGraph-метаданные для превью ссылок
  app.get('/og-preview', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { url } = request.query as { url?: string }
    if (typeof url !== 'string' || !url) return reply.code(400).send({ error: 'Укажите url' })
    if (url.length > 2048) return reply.code(400).send({ error: 'Слишком длинный url' })

    let cacheKey: string
    try { cacheKey = linkPreviewCacheKey(url) } catch { return reply.send({}) }
    const cached = previewCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return reply.send(cached.data)

    try {
      let pending = previewPending.get(cacheKey)
      if (!pending) {
        pending = (async () => {
          const limit = await checkPreviewFetchLimit(request)
          if (!limit.isAllowed && limit.isExceeded) throw new PreviewFetchRateLimitError(Math.max(1, Math.ceil(limit.ttl / 1000)))
          return fetchLinkPreview(url)
        })()
        previewPending.set(cacheKey, pending)
      }
      const data = await pending
      if (previewCache.size >= PREVIEW_CACHE_MAX) previewCache.delete(previewCache.keys().next().value as string)
      const ttl = data.image || data.video || data.description ? PREVIEW_CACHE_TTL : PREVIEW_TEXT_ONLY_CACHE_TTL
      previewCache.set(cacheKey, { expiresAt: Date.now() + ttl, data })
      return reply.send(data)
    } catch (error) {
      if (error instanceof PreviewFetchRateLimitError) {
        return reply.header('retry-after', error.retryAfterSec).code(429).send({
          code: 'rate_limited',
          error: `Слишком много попыток подряд. Подождите ${error.retryAfterSec} сек и попробуйте снова`,
          retryAfterSec: error.retryAfterSec,
        })
      }
      return reply.send({})
    } finally {
      previewPending.delete(cacheKey)
    }
  })
}

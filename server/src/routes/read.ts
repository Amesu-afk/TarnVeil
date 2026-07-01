import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader } from '../lib/auth'
import { emitToUser } from '../lib/realtime'
import { fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview'

const EPOCH = new Date(0)
const PREVIEW_CACHE_TTL = 10 * 60 * 1000
const PREVIEW_CACHE_MAX = 500
const previewCache = new Map<string, { expiresAt: number; data: LinkPreviewData }>()
const previewPending = new Map<string, Promise<LinkPreviewData>>()

// Индикатор непрочитанного с запоминанием между заходами: ReadState хранит «до куда прочитано».
export async function readRoutes(app: FastifyInstance) {
  // Сколько непрочитанного по каналам и личным чатам
  app.get('/unread', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const states = await prisma.readState.findMany({ where: { userId: user.userId } })
    const lastRead = new Map<string, Date>() // `${kind}:${refId}` -> когда прочитано
    for (const s of states) lastRead.set(`${s.kind}:${s.refId}`, s.lastReadAt)

    // Текстовые каналы пользователя (по членствам)
    const memberships = await prisma.membership.findMany({
      where: { userId: user.userId },
      select: { server: { select: { channels: { select: { id: true, type: true } } } } }
    })
    const channelIds = memberships.flatMap((m) =>
      m.server.channels.filter((c) => c.type !== 'voice').map((c) => c.id)
    )

    // Считаем непрочитанное по всем каналам параллельно (а не последовательным циклом запросов).
    const channels: Record<string, number> = {}
    await Promise.all(
      channelIds.map(async (cid) => {
        const since = lastRead.get(`channel:${cid}`) ?? EPOCH
        const count = await prisma.message.count({
          where: { channelId: cid, authorId: { not: user.userId }, createdAt: { gt: since } }
        })
        if (count > 0) channels[cid] = count
      })
    )

    // Личка: собеседники из переписок
    const recent = await prisma.directMessage.findMany({
      where: { OR: [{ senderId: user.userId }, { recipientId: user.userId }] },
      select: { senderId: true, recipientId: true },
      orderBy: { createdAt: 'desc' },
      take: 500
    })
    const partnerIds = new Set<string>()
    for (const p of recent) partnerIds.add(p.senderId === user.userId ? p.recipientId : p.senderId)

    const dms: Record<string, number> = {}
    await Promise.all(
      Array.from(partnerIds).map(async (pid) => {
        const since = lastRead.get(`dm:${pid}`) ?? EPOCH
        const count = await prisma.directMessage.count({
          where: { senderId: pid, recipientId: user.userId, createdAt: { gt: since } }
        })
        if (count > 0) dms[pid] = count
      })
    )

    return reply.send({ channels, dms })
  })

  // Отметить чат прочитанным «до сейчас»
  app.post('/read', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { kind, refId } = (request.body ?? {}) as { kind?: string; refId?: string }
    if ((kind !== 'channel' && kind !== 'dm') || !refId) return reply.code(400).send({ error: 'Неверные kind/refId' })

    const now = new Date()
    await prisma.readState.upsert({
      where: { userId_kind_refId: { userId: user.userId, kind, refId } },
      update: { lastReadAt: now },
      create: { userId: user.userId, kind, refId, lastReadAt: now }
    })
    // В личке сообщаем автору, что его сообщения прочитаны (для индикатора «прочитано» —
    // две галочки). refId диалога = id собеседника, чьи сообщения мы только что прочитали.
    if (kind === 'dm') {
      emitToUser(refId, 'dm_read', { byUserId: user.userId, at: now.toISOString() })
    }
    return reply.send({ ok: true })
  })

  // Получить OpenGraph-метаданные для превью ссылок
  app.get('/og-preview', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { url } = request.query as { url?: string }
    if (!url) return reply.code(400).send({ error: 'Укажите url' })
    if (url.length > 2048) return reply.code(400).send({ error: 'Слишком длинный url' })

    const cached = previewCache.get(url)
    if (cached && cached.expiresAt > Date.now()) return reply.send(cached.data)

    try {
      let pending = previewPending.get(url)
      if (!pending) {
        pending = fetchLinkPreview(url)
        previewPending.set(url, pending)
      }
      const data = await pending
      if (previewCache.size >= PREVIEW_CACHE_MAX) previewCache.delete(previewCache.keys().next().value as string)
      previewCache.set(url, { expiresAt: Date.now() + PREVIEW_CACHE_TTL, data })
      return reply.send(data)
    } catch {
      return reply.send({})
    } finally {
      previewPending.delete(url)
    }
  })
}

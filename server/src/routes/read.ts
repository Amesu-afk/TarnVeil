import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { emitToUser } from '../lib/realtime'
import { fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview'
import { requireActiveUser } from '../lib/requireActiveUser'

const EPOCH = new Date(0)
const PREVIEW_CACHE_TTL = 10 * 60 * 1000
const PREVIEW_CACHE_MAX = 500
const previewCache = new Map<string, { expiresAt: number; data: LinkPreviewData }>()
const previewPending = new Map<string, Promise<LinkPreviewData>>()

// Индикатор непрочитанного с запоминанием между заходами: ReadState хранит «до куда прочитано».
export async function readRoutes(app: FastifyInstance) {
  // Сколько непрочитанного по личным чатам. Текстовых каналов в сообществах нет (там
  // обсуждения со своим счётчиком), поэтому канальную ветку отсюда убрали: она делала
  // COUNT на каждый канал каждого сообщества, а клиент этот кусок ответа выбрасывал.
  app.get('/unread', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const states = await prisma.readState.findMany({ where: { userId: user.userId, kind: 'dm' } })
    const lastRead = new Map<string, Date>() // refId (собеседник) -> когда прочитано
    for (const s of states) lastRead.set(s.refId, s.lastReadAt)

    // Личка: ВСЕ, кто когда-либо писал мне (на счётчик влияют только входящие).
    // Раньше собеседники брались из последних 500 сообщений — старый непрочитанный
    // диалог выпадал из счётчиков, если его вытесняла активная переписка.
    const senders = await prisma.directMessage.groupBy({
      by: ['senderId'],
      where: { recipientId: user.userId }
    })
    const partnerIds = new Set<string>(senders.map((s) => s.senderId))

    const dms: Record<string, number> = {}
    await Promise.all(
      Array.from(partnerIds).map(async (pid) => {
        const since = lastRead.get(pid) ?? EPOCH
        const count = await prisma.directMessage.count({
          where: { senderId: pid, recipientId: user.userId, createdAt: { gt: since } }
        })
        if (count > 0) dms[pid] = count
      })
    )

    return reply.send({ dms })
  })

  // Отметить диалог прочитанным «до сейчас»
  app.post('/read', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { kind, refId } = (request.body ?? {}) as { kind?: string; refId?: string }
    if (kind !== 'dm' || !refId) return reply.code(400).send({ error: 'Неверные kind/refId' })

    const now = new Date()
    await prisma.readState.upsert({
      where: { userId_kind_refId: { userId: user.userId, kind, refId } },
      update: { lastReadAt: now },
      create: { userId: user.userId, kind, refId, lastReadAt: now }
    })
    // Сообщаем автору, что его сообщения прочитаны (для индикатора «прочитано» — две
    // галочки). refId диалога = id собеседника, чьи сообщения мы только что прочитали.
    emitToUser(refId, 'dm_read', { byUserId: user.userId, at: now.toISOString() })
    return reply.send({ ok: true })
  })

  // Получить OpenGraph-метаданные для превью ссылок
  app.get('/og-preview', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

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

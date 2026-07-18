import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { decryptDM } from '../lib/dmCrypto'
import { purgeDmConversation } from '../lib/dmCleanup'
import { requireActiveUser } from '../lib/requireActiveUser'

const replyPreviewSelect = {
  id: true,
  content: true,
  senderId: true,
  attachmentUrl: true,
  attachmentName: true,
  attachmentType: true,
  editedAt: true,
  deletedAt: true,
  sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
} as const

type DmReactionRow = { emoji: string; userId: string }

function summarizeDmReactions(rows: DmReactionRow[], viewerId: string) {
  const grouped = new Map<string, { emoji: string; count: number; mine: boolean }>()
  for (const row of rows) {
    const current = grouped.get(row.emoji)
    if (current) {
      current.count += 1
      if (row.userId === viewerId) current.mine = true
    } else {
      grouped.set(row.emoji, { emoji: row.emoji, count: 1, mine: row.userId === viewerId })
    }
  }
  return Array.from(grouped.values())
}

export async function dmRoutes(app: FastifyInstance) {
  // Список диалогов: с кем уже переписывался + последнее сообщение (для экрана «Друзья»)
  app.get('/dm', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    // Последнее сообщение КАЖДОЙ пары собеседников выбираем на уровне SQL (оконная
    // функция), а не из «последних 200 сообщений всей лички» — иначе флуд в одном
    // чате выталкивал остальные диалоги из списка. LIMIT 100 — защита размера ответа
    // (диалогов свежее сотого в сайдбаре всё равно никто не листает).
    // Идентификаторы в кавычках и алиас derived-таблицы — обязательны для PostgreSQL
    // (незакавыченные имена он приводит к нижнему регистру); SQLite такой синтаксис тоже понимает.
    const lastIds = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM (
        SELECT id, "createdAt",
               ROW_NUMBER() OVER (
                 PARTITION BY CASE WHEN "senderId" = ${user.userId} THEN "recipientId" ELSE "senderId" END
                 ORDER BY "createdAt" DESC, id DESC
               ) AS rn
        FROM "DirectMessage"
        WHERE "senderId" = ${user.userId} OR "recipientId" = ${user.userId}
      ) AS t
      WHERE rn = 1
      ORDER BY "createdAt" DESC
      LIMIT 100
    `
    const rows = await prisma.directMessage.findMany({
      where: { id: { in: lastIds.map((r) => r.id) } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        content: true,
        createdAt: true,
        editedAt: true,
        deletedAt: true,
        senderId: true,
        attachmentUrl: true,
        attachmentName: true,
        attachmentType: true,
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } },
        recipient: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } }
      }
    })

    const seen = new Set<string>()
    const conversations: {
      user: { id: string; username: string; displayName: string | null; avatarUrl: string | null; lastSeenAt: Date | null }
      lastMessageId: string
      lastContent: string
      lastAt: Date
      lastAttachmentUrl: string | null
      lastAttachmentName: string | null
      lastAttachmentType: string | null
    }[] = []
    for (const m of rows) {
      const other = m.senderId === user.userId ? m.recipient : m.sender
      if (seen.has(other.id)) continue
      seen.add(other.id)
      conversations.push({
        user: other,
        lastMessageId: m.id,
        lastContent: m.deletedAt ? 'Сообщение удалено' : decryptDM(m.content),
        lastAt: m.createdAt,
        lastAttachmentUrl: m.attachmentUrl,
        lastAttachmentName: m.attachmentName,
        lastAttachmentType: m.attachmentType
      })
    }
    return reply.send({ conversations })
  })

  // История переписки с конкретным пользователем. Курсор — id самого старого
  // сообщения на клиенте; следующая страница продолжает историю перед ним.
  app.get('/dm/:userId/messages', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    const { before, limit: rawLimit } = request.query as { before?: string; limit?: string }
    const parsedLimit = Number(rawLimit)
    const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(10, Math.floor(parsedLimit))) : 50

    if (before) {
      const cursor = await prisma.directMessage.findUnique({
        where: { id: before },
        select: { senderId: true, recipientId: true }
      })
      const belongsToConversation =
        cursor &&
        ((cursor.senderId === user.userId && cursor.recipientId === userId) ||
          (cursor.senderId === userId && cursor.recipientId === user.userId))
      if (!belongsToConversation) return reply.code(400).send({ error: 'Некорректный курсор истории' })
    }

    const rows = await prisma.directMessage.findMany({
      where: {
        OR: [
          { senderId: user.userId, recipientId: userId },
          { senderId: userId, recipientId: user.userId }
        ]
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      select: {
        id: true,
        clientId: true,
        replyToId: true,
        content: true,
        createdAt: true,
        editedAt: true,
        deletedAt: true,
        senderId: true,
        recipientId: true,
        pinned: true,
        attachmentUrl: true,
        attachmentName: true,
        attachmentType: true,
        attachmentSize: true,
        reactions: {
          select: { emoji: true, userId: true },
          orderBy: { createdAt: 'asc' }
        },
        replyTo: { select: replyPreviewSelect },
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
      }
    })
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].id : null
    page.reverse() // отдаём в хронологическом порядке (сначала старые)

    // «До куда собеседник прочитал» — его отметка о прочтении нашей переписки
    // (ReadState собеседника: kind='dm', refId=мой id). По ней клиент рисует «прочитано»
    // (две галочки) у своих сообщений, отправленных раньше этого момента.
    const peerRead = await prisma.readState.findUnique({
      where: { userId_kind_refId: { userId, kind: 'dm', refId: user.userId } },
      select: { lastReadAt: true }
    })

    return reply.send({
      messages: page.map((m) => ({
        ...m,
        content: m.deletedAt ? '' : decryptDM(m.content),
        reactions: summarizeDmReactions(m.reactions, user.userId),
        replyTo: m.replyTo
          ? { ...m.replyTo, content: m.replyTo.deletedAt ? '' : decryptDM(m.replyTo.content) }
          : null
      })),
      hasMore,
      nextCursor,
      peerReadAt: peerRead?.lastReadAt ?? null
    })
  })

  // Удалить ВСЮ переписку с пользователем — у обоих участников.
  // Сама дружба остаётся (только история стирается); кнопка «Удалить из друзей»
  // делает обе чистки сразу.
  app.delete('/dm/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя удалить переписку с собой' })
    await purgeDmConversation(user.userId, userId)
    return reply.send({ ok: true })
  })

  // Общие сообщества: серверы, где участники И я, И собеседник.
  // Возвращаем только МОИ серверы (чужие сообщества не раскрываем).
  app.get('/dm/:userId/common-servers', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }

    const servers = await prisma.server.findMany({
      where: {
        AND: [
          { memberships: { some: { userId: user.userId } } },
          { memberships: { some: { userId } } }
        ]
      },
      select: { id: true, name: true },
      orderBy: { createdAt: 'asc' }
    })
    return reply.send({ servers })
  })

  // Закрепить/открепить сообщение в личке (тоггл). Доступ — участник переписки.
  app.post('/dm/messages/:id/pin', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }

    const msg = await prisma.directMessage.findUnique({
      where: { id },
      select: { senderId: true, recipientId: true, pinned: true }
    })
    if (!msg) return reply.code(404).send({ error: 'Сообщение не найдено' })
    if (msg.senderId !== user.userId && msg.recipientId !== user.userId)
      return reply.code(403).send({ error: 'Нет доступа' })

    const updated = await prisma.directMessage.update({
      where: { id },
      data: { pinned: !msg.pinned },
      select: { id: true, pinned: true }
    })
    return reply.send(updated)
  })

  // Закреплённые сообщения переписки (для инфо-панели; без лимита истории в 50)
  app.get('/dm/:userId/pinned', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }

    const messages = await prisma.directMessage.findMany({
      where: {
        pinned: true,
        OR: [
          { senderId: user.userId, recipientId: userId },
          { senderId: userId, recipientId: user.userId }
        ]
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        clientId: true,
        replyToId: true,
        content: true,
        createdAt: true,
        editedAt: true,
        deletedAt: true,
        senderId: true,
        attachmentUrl: true,
        attachmentName: true,
        reactions: {
          select: { emoji: true, userId: true },
          orderBy: { createdAt: 'asc' }
        },
        replyTo: { select: replyPreviewSelect },
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
      }
    })
    return reply.send({
      messages: messages.map((m) => ({
        ...m,
        content: m.deletedAt ? '' : decryptDM(m.content),
        reactions: summarizeDmReactions(m.reactions, user.userId),
        replyTo: m.replyTo
          ? { ...m.replyTo, content: m.replyTo.deletedAt ? '' : decryptDM(m.replyTo.content) }
          : null
      }))
    })
  })
}

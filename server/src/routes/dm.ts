import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { decryptDM } from '../lib/dmCrypto'
import { purgeDmConversation } from '../lib/dmCleanup'
import { requireActiveUser } from '../lib/requireActiveUser'
import { summarizeReactions } from '../lib/reactions'
import { userCardSelect, userWithLastSeenSelect } from '../lib/userSelect'
import { parseDmThread, readKindForThread } from '../lib/dmThread'

const replyPreviewSelect = {
  id: true,
  content: true,
  senderId: true,
  attachmentUrl: true,
  attachmentName: true,
  attachmentType: true,
  editedAt: true,
  deletedAt: true,
  sender: { select: userCardSelect }
} as const

export async function dmRoutes(app: FastifyInstance) {
  // Список диалогов: с кем уже переписывался + последнее сообщение (для экрана «Друзья»)
  app.get('/dm', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    // Последнее сообщение КАЖДОЙ пары собеседников выбираем на уровне SQL (оконная
    // функция), а не из «последних 200 сообщений всей лички» — иначе флуд в одном
    // чате выталкивал остальные диалоги из списка. LIMIT 100 — защита размера ответа
    // (диалогов свежее сотого в сайдбаре всё равно никто не листает).
    //
    // Окно ограничено последними сообщениями с каждой стороны: оконная функция сама
    // по себе читала ВСЮ переписку пользователя, и один активный чат на миллион
    // сообщений растягивал открытие сайдбара на секунды. 5000 последних — это больше,
    // чем нужно для 100 диалогов, и обе половины идут по индексам (senderId/recipientId,
    // createdAt), без seq scan по всей таблице.
    // Идентификаторы в кавычках и алиас derived-таблицы — обязательны для PostgreSQL
    // (незакавыченные имена он приводит к нижнему регистру).
    const lastIds = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM (
        SELECT id, "createdAt",
               ROW_NUMBER() OVER (
                 PARTITION BY peer, "thread"
                 ORDER BY "createdAt" DESC, id DESC
               ) AS rn
        FROM (
          (SELECT id, "createdAt", "thread", "recipientId" AS peer
             FROM "DirectMessage"
            WHERE "senderId" = ${user.userId}
            ORDER BY "createdAt" DESC, id DESC
            LIMIT 5000)
          UNION ALL
          (SELECT id, "createdAt", "thread", "senderId" AS peer
             FROM "DirectMessage"
            WHERE "recipientId" = ${user.userId}
            ORDER BY "createdAt" DESC, id DESC
            LIMIT 5000)
        ) AS recent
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
        kind: true,
        thread: true,
        createdAt: true,
        editedAt: true,
        deletedAt: true,
        senderId: true,
        attachmentUrl: true,
        attachmentName: true,
        attachmentType: true,
        sender: { select: userWithLastSeenSelect },
        recipient: { select: userWithLastSeenSelect }
      }
    })

    const seen = new Set<string>()
    const conversations: {
      user: { id: string; username: string; displayName: string | null; avatarUrl: string | null; lastSeenAt: Date | null }
      thread: string
      lastMessageId: string
      lastContent: string
      lastKind: string
      lastAt: Date
      lastAttachmentUrl: string | null
      lastAttachmentName: string | null
      lastAttachmentType: string | null
    }[] = []
    for (const m of rows) {
      const other = m.senderId === user.userId ? m.recipient : m.sender
      // Пара собеседников может иметь два потока: обычный и секретный. Это две
      // отдельные строки списка, поэтому дедупликация идёт по паре (кто, поток).
      const key = `${other.id}:${m.thread}`
      if (seen.has(key)) continue
      seen.add(key)
      conversations.push({
        user: other,
        thread: m.thread,
        lastMessageId: m.id,
        lastContent: m.deletedAt ? 'Сообщение удалено' : decryptDM(m.content),
        lastKind: m.kind,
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
    const { before, limit: rawLimit, thread: rawThread } = request.query as {
      before?: string
      limit?: string
      thread?: string
    }
    const thread = parseDmThread(rawThread)
    const parsedLimit = Number(rawLimit)
    const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(10, Math.floor(parsedLimit))) : 50

    if (before) {
      const cursor = await prisma.directMessage.findUnique({
        where: { id: before },
        select: { senderId: true, recipientId: true, thread: true }
      })
      const belongsToConversation =
        cursor &&
        cursor.thread === thread &&
        ((cursor.senderId === user.userId && cursor.recipientId === userId) ||
          (cursor.senderId === userId && cursor.recipientId === user.userId))
      if (!belongsToConversation) return reply.code(400).send({ error: 'Некорректный курсор истории' })
    }

    const rows = await prisma.directMessage.findMany({
      where: {
        thread,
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
        kind: true,
        thread: true,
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
          select: { emoji: true, userId: true, createdAt: true, user: { select: userCardSelect } },
          orderBy: { createdAt: 'asc' }
        },
        replyTo: { select: replyPreviewSelect },
        sender: { select: userCardSelect }
      }
    })
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    const nextCursor = hasMore && page.length > 0 ? page[page.length - 1].id : null
    page.reverse() // отдаём в хронологическом порядке (сначала старые)

    // «До куда собеседник прочитал» — его отметка о прочтении именно ЭТОГО потока
    // (ReadState собеседника: kind='dm' для обычного, 'dm_secret' для секретного,
    // refId — мой id). По ней клиент рисует «прочитано» у своих сообщений.
    const peerRead = await prisma.readState.findUnique({
      where: { userId_kind_refId: { userId, kind: readKindForThread(thread), refId: user.userId } },
      select: { lastReadAt: true }
    })

    return reply.send({
      messages: page.map((m) => ({
        ...m,
        content: m.deletedAt ? '' : decryptDM(m.content),
        reactions: summarizeReactions(m.reactions, user.userId),
        replyTo: m.replyTo
          ? { ...m.replyTo, content: m.replyTo.deletedAt ? '' : decryptDM(m.replyTo.content) }
          : null
      })),
      hasMore,
      nextCursor,
      peerReadAt: peerRead?.lastReadAt ?? null
    })
  })

  // Удалить переписку с пользователем — у обоих участников. Без ?thread стирает
  // оба потока (прежнее поведение); ?thread=secret — только секретный чат.
  // Сама дружба остаётся (только история стирается); кнопка «Удалить из друзей»
  // делает обе чистки сразу.
  app.delete('/dm/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    const { thread: rawThread } = request.query as { thread?: string }
    const thread = rawThread === undefined ? undefined : parseDmThread(rawThread)
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя удалить переписку с собой' })
    await purgeDmConversation(user.userId, userId, thread)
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

    const updated = await prisma.directMessage.updateMany({
      where: { id, pinned: msg.pinned },
      data: { pinned: !msg.pinned }
    })
    if (updated.count === 0) {
      // Параллельный тоггл уже переключил — отдаём актуальное состояние, а не спорим.
      const current = await prisma.directMessage.findUnique({ where: { id }, select: { id: true, pinned: true } })
      return reply.send(current ?? { id, pinned: !msg.pinned })
    }
    return reply.send({ id, pinned: !msg.pinned })
  })

  // Закреплённые сообщения переписки (для инфо-панели; без лимита истории в 50)
  app.get('/dm/:userId/pinned', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    const { thread: rawThread } = request.query as { thread?: string }
    const thread = parseDmThread(rawThread)

    const messages = await prisma.directMessage.findMany({
      where: {
        pinned: true,
        thread,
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
        thread: true,
        createdAt: true,
        editedAt: true,
        deletedAt: true,
        senderId: true,
        attachmentUrl: true,
        attachmentName: true,
        reactions: {
          select: { emoji: true, userId: true, createdAt: true, user: { select: userCardSelect } },
          orderBy: { createdAt: 'asc' }
        },
        replyTo: { select: replyPreviewSelect },
        sender: { select: userCardSelect }
      }
    })
    return reply.send({
      messages: messages.map((m) => ({
        ...m,
        content: m.deletedAt ? '' : decryptDM(m.content),
        reactions: summarizeReactions(m.reactions, user.userId),
        replyTo: m.replyTo
          ? { ...m.replyTo, content: m.replyTo.deletedAt ? '' : decryptDM(m.replyTo.content) }
          : null
      }))
    })
  })
}

import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader } from '../lib/auth'
import { decryptDM } from '../lib/dmCrypto'

export async function dmRoutes(app: FastifyInstance) {
  // Список диалогов: с кем уже переписывался + последнее сообщение (для экрана «Друзья»)
  app.get('/dm', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    // Берём недавние сообщения и сворачиваем по «другому» собеседнику (последнее на пару)
    const rows = await prisma.directMessage.findMany({
      where: { OR: [{ senderId: user.userId }, { recipientId: user.userId }] },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        content: true,
        createdAt: true,
        senderId: true,
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        recipient: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
      }
    })

    const seen = new Set<string>()
    const conversations: { user: { id: string; username: string }; lastContent: string; lastAt: Date }[] = []
    for (const m of rows) {
      const other = m.senderId === user.userId ? m.recipient : m.sender
      if (seen.has(other.id)) continue
      seen.add(other.id)
      conversations.push({ user: other, lastContent: decryptDM(m.content), lastAt: m.createdAt })
    }
    return reply.send({ conversations })
  })

  // История переписки с конкретным пользователем (последние 50)
  app.get('/dm/:userId/messages', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { userId } = request.params as { userId: string }

    const messages = await prisma.directMessage.findMany({
      where: {
        OR: [
          { senderId: user.userId, recipientId: userId },
          { senderId: userId, recipientId: user.userId }
        ]
      },
      orderBy: { createdAt: 'desc' }, // берём 50 САМЫХ НОВЫХ
      take: 50,
      select: {
        id: true,
        content: true,
        createdAt: true,
        senderId: true,
        recipientId: true,
        pinned: true,
        attachmentUrl: true,
        attachmentName: true,
        attachmentType: true,
        attachmentSize: true,
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
      }
    })
    messages.reverse() // отдаём в хронологическом порядке (сначала старые)
    return reply.send({ messages: messages.map((m) => ({ ...m, content: decryptDM(m.content) })) })
  })

  // Общие сообщества: серверы, где участники И я, И собеседник.
  // Возвращаем только МОИ серверы (чужие сообщества не раскрываем).
  app.get('/dm/:userId/common-servers', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
        content: true,
        createdAt: true,
        senderId: true,
        attachmentUrl: true,
        attachmentName: true,
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
      }
    })
    return reply.send({ messages: messages.map((m) => ({ ...m, content: decryptDM(m.content) })) })
  })
}

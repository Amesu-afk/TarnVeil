import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader } from '../lib/auth'
import { emitToUser } from '../lib/realtime'
import { isBlocked } from '../lib/blocks'
import { purgeDmConversation } from '../lib/dmCleanup'

export async function friendsRoutes(app: FastifyInstance) {
  // Список друзей (принятые дружбы) — отдаём «другого» участника пары
  app.get('/friends', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const rows = await prisma.friendship.findMany({
      where: {
        status: 'accepted',
        OR: [{ requesterId: user.userId }, { addresseeId: user.userId }]
      },
      select: {
        requester: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } },
        addressee: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } }
      }
    })
    const friends = rows.map((r) => (r.requester.id === user.userId ? r.addressee : r.requester))
    return reply.send({ friends })
  })

  // Входящие и исходящие заявки (pending)
  app.get('/friends/requests', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const [incoming, outgoing] = await Promise.all([
      prisma.friendship.findMany({
        where: { status: 'pending', addresseeId: user.userId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, requester: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } }
      }),
      prisma.friendship.findMany({
        where: { status: 'pending', requesterId: user.userId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, addressee: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } }
      })
    ])
    return reply.send({
      incoming: incoming.map((r) => ({ id: r.id, user: r.requester })),
      outgoing: outgoing.map((r) => ({ id: r.id, user: r.addressee }))
    })
  })

  // Отправить заявку по нику
  app.post('/friends/requests', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { username } = (request.body ?? {}) as { username?: string }
    const name = (username ?? '').trim()
    if (!name) return reply.code(400).send({ error: 'Укажи имя пользователя' })

    const target = await prisma.user.findUnique({
      where: { username: name },
      select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true }
    })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (target.id === user.userId) return reply.code(400).send({ error: 'Нельзя добавить самого себя' })

    // Блокировка (в любую сторону) — заявку отправить нельзя.
    if (await isBlocked(user.userId, target.id)) {
      return reply.code(403).send({ error: 'Действие недоступно' })
    }

    // Уже есть дружба/заявка в любую сторону?
    const existing = await prisma.friendship.findFirst({
      where: {
        OR: [
          { requesterId: user.userId, addresseeId: target.id },
          { requesterId: target.id, addresseeId: user.userId }
        ]
      }
    })
    if (existing) {
      if (existing.status === 'accepted') return reply.code(400).send({ error: 'Вы уже друзья' })
      // Встречная заявка от него — сразу принимаем (как в Discord)
      if (existing.addresseeId === user.userId) {
        await prisma.friendship.update({ where: { id: existing.id }, data: { status: 'accepted' } })
        emitToUser(target.id, 'friend_update', {})
        emitToUser(user.userId, 'friend_update', {})
        return reply.send({ status: 'accepted' })
      }
      return reply.code(400).send({ error: 'Заявка уже отправлена' })
    }

    await prisma.friendship.create({ data: { requesterId: user.userId, addresseeId: target.id } })
    emitToUser(target.id, 'friend_request', { from: user.username })
    return reply.code(201).send({ status: 'pending' })
  })

  // Принять заявку (только адресат)
  app.post('/friends/requests/:id/accept', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { id } = request.params as { id: string }
    const fr = await prisma.friendship.findUnique({ where: { id } })
    if (!fr || fr.status !== 'pending' || fr.addresseeId !== user.userId) {
      return reply.code(404).send({ error: 'Заявка не найдена' })
    }
    await prisma.friendship.update({ where: { id }, data: { status: 'accepted' } })
    emitToUser(fr.requesterId, 'friend_update', {})
    emitToUser(fr.addresseeId, 'friend_update', {})
    return reply.send({ ok: true })
  })

  // Отклонить (адресат) или отменить (отправитель) заявку
  app.delete('/friends/requests/:id', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { id } = request.params as { id: string }
    const fr = await prisma.friendship.findUnique({ where: { id } })
    if (!fr || fr.status !== 'pending' || (fr.addresseeId !== user.userId && fr.requesterId !== user.userId)) {
      return reply.code(404).send({ error: 'Заявка не найдена' })
    }
    await prisma.friendship.delete({ where: { id } })
    emitToUser(fr.requesterId, 'friend_update', {})
    emitToUser(fr.addresseeId, 'friend_update', {})
    return reply.send({ ok: true })
  })

  // Мои персональные ники для друзей: { [targetId]: nickname } — видны только мне
  app.get('/friends/nicknames', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const rows = await prisma.friendNickname.findMany({
      where: { ownerId: user.userId },
      select: { targetId: true, nickname: true }
    })
    const nicknames: Record<string, string> = {}
    for (const r of rows) nicknames[r.targetId] = r.nickname
    return reply.send({ nicknames })
  })

  // Поставить/сменить/убрать (пустая строка = убрать) персональный ник другу
  app.post('/friends/nickname', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { userId, nickname } = (request.body ?? {}) as { userId?: string; nickname?: string }
    const targetId = (userId ?? '').trim()
    if (!targetId) return reply.code(400).send({ error: 'Не указан пользователь' })
    if (targetId === user.userId) return reply.code(400).send({ error: 'Нельзя задать ник себе' })
    const nick = (nickname ?? '').trim().slice(0, 32)

    // Ник можно ставить только друзьям (приватная подпись собеседника)
    const friendship = await prisma.friendship.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { requesterId: user.userId, addresseeId: targetId },
          { requesterId: targetId, addresseeId: user.userId }
        ]
      }
    })
    if (!friendship) return reply.code(404).send({ error: 'Это не ваш друг' })

    if (!nick) {
      await prisma.friendNickname.deleteMany({ where: { ownerId: user.userId, targetId } })
      return reply.send({ ok: true, nickname: null })
    }
    await prisma.friendNickname.upsert({
      where: { ownerId_targetId: { ownerId: user.userId, targetId } },
      create: { ownerId: user.userId, targetId, nickname: nick },
      update: { nickname: nick }
    })
    return reply.send({ ok: true, nickname: nick })
  })

  // Удалить друга
  app.delete('/friends/:userId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { userId } = request.params as { userId: string }
    const fr = await prisma.friendship.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { requesterId: user.userId, addresseeId: userId },
          { requesterId: userId, addresseeId: user.userId }
        ]
      }
    })
    if (!fr) return reply.code(404).send({ error: 'Такого друга нет' })
    await prisma.friendship.delete({ where: { id: fr.id } })
    await purgeDmConversation(user.userId, userId)
    emitToUser(userId, 'friend_update', {})
    emitToUser(user.userId, 'friend_update', {})
    return reply.send({ ok: true })
  })
}

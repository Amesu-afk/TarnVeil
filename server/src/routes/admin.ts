import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader, isAdmin } from '../lib/auth'
import { logAdminAction } from '../lib/audit'
import { disconnectUser } from '../lib/realtime'

// Роуты модерации — доступны только глобальному администратору (см. ADMIN_USERS в .env).
export async function adminRoutes(app: FastifyInstance) {
  // Список всех пользователей со статистикой и статусом бана — основа админ-панели.
  app.get('/admin/users', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        createdAt: true,
        lastSeenAt: true,
        bannedAt: true,
        bannedUntil: true,
        bannedReason: true,
        _count: { select: { messages: true, ownedServers: true, memberships: true } }
      }
    })
    // Флаг админа считаем на сервере (по логину) — клиенту, чтобы прятать опасные действия.
    return reply.send({ users: users.map((u) => ({ ...u, isAdmin: isAdmin({ username: u.username }) })) })
  })

  // Забанить пользователя (обратимо). days: число дней или null/0 = бессрочно. Кикаем его сокеты.
  app.post('/admin/users/:userId/ban', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    const body = (request.body ?? {}) as { reason?: string; days?: number | null }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя забанить самого себя' })

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (isAdmin({ username: target.username }))
      return reply.code(400).send({ error: 'Нельзя забанить другого администратора' })

    const days = typeof body.days === 'number' && body.days > 0 ? body.days : null
    const reason = (body.reason ?? '').trim().slice(0, 500) || null
    const bannedUntil = days ? new Date(Date.now() + days * 86400000) : null

    await prisma.user.update({
      where: { id: userId },
      data: { bannedAt: new Date(), bannedUntil, bannedReason: reason }
    })
    disconnectUser(userId) // мгновенно выкидываем из реального времени
    await logAdminAction(
      user,
      'ban',
      'user',
      userId,
      `${days ? days + ' дн.' : 'бессрочно'}${reason ? ' · ' + reason : ''}`,
      target.username
    )
    return reply.send({ ok: true, bannedUntil })
  })

  // Снять бан
  app.post('/admin/users/:userId/unban', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })

    await prisma.user.update({
      where: { id: userId },
      data: { bannedAt: null, bannedUntil: null, bannedReason: null }
    })
    await logAdminAction(user, 'unban', 'user', userId, '', target.username)
    return reply.send({ ok: true })
  })

  // Журнал действий администраторов (последние 200)
  app.get('/admin/audit', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const actions = await prisma.adminAction.findMany({ orderBy: { createdAt: 'desc' }, take: 200 })
    return reply.send({ actions })
  })

  // Удалить пользователя со всеми его данными (только админ).
  app.delete('/admin/users/:userId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя удалить самого себя' })

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (isAdmin({ username: target.username }))
      return reply.code(400).send({ error: 'Нельзя удалить другого администратора' })

    // Порядок важен (FK): сначала его серверы (каскадом уйдут их каналы→сообщения,
    // участники, приглашения), затем его сообщения в чужих серверах (у Message.author
    // каскада нет), потом сам пользователь (его Membership уйдут каскадом).
    await prisma.$transaction([
      prisma.server.deleteMany({ where: { ownerId: userId } }),
      prisma.message.deleteMany({ where: { authorId: userId } }),
      prisma.user.delete({ where: { id: userId } })
    ])
    await logAdminAction(user, 'delete_user', 'user', userId, '', target.username)
    return reply.send({ ok: true })
  })
}

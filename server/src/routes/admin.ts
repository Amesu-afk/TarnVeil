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

  // Сводная статистика платформы для дашборда: тоталы, активность, график регистраций, топы.
  app.get('/admin/stats', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const now = Date.now()
    const DAY = 86400000
    const since24 = new Date(now - DAY)
    const since7 = new Date(now - 7 * DAY)
    const since30 = new Date(now - 30 * DAY)

    // Дешёвые счётчики — параллельно.
    const [
      users,
      servers,
      channels,
      messages,
      dms,
      discussions,
      posts,
      events,
      usersNew7,
      usersNew30,
      messages7,
      reportsOpen
    ] = await Promise.all([
      prisma.user.count(),
      prisma.server.count(),
      prisma.channel.count(),
      prisma.message.count(),
      prisma.directMessage.count(),
      prisma.discussion.count(),
      prisma.post.count(),
      prisma.event.count(),
      prisma.user.count({ where: { createdAt: { gte: since7 } } }),
      prisma.user.count({ where: { createdAt: { gte: since30 } } }),
      prisma.message.count({ where: { createdAt: { gte: since7 } } }),
      prisma.report.count({ where: { resolved: false } })
    ])

    // Активность, активные баны и помесячный график — считаем в JS по «лёгким» полям всех юзеров
    // (для учебного масштаба дешевле, чем несколько отдельных запросов с датами).
    const allUsers = await prisma.user.findMany({
      select: { createdAt: true, lastSeenAt: true, bannedAt: true, bannedUntil: true }
    })
    let bannedActive = 0
    let activeDay = 0
    let activeWeek = 0
    for (const u of allUsers) {
      if (u.bannedAt && (!u.bannedUntil || u.bannedUntil.getTime() > now)) bannedActive++
      if (u.lastSeenAt) {
        const t = u.lastSeenAt.getTime()
        if (t >= since24.getTime()) activeDay++
        if (t >= since7.getTime()) activeWeek++
      }
    }

    // Регистрации по дням за 14 дней (UTC-дата YYYY-MM-DD; 0 для «пустых» дней — ровный график).
    const DAYS = 14
    const signups: { date: string; count: number }[] = []
    const idx = new Map<string, number>()
    for (let i = DAYS - 1; i >= 0; i--) {
      const key = new Date(now - i * DAY).toISOString().slice(0, 10)
      idx.set(key, signups.length)
      signups.push({ date: key, count: 0 })
    }
    for (const u of allUsers) {
      const j = idx.get(u.createdAt.toISOString().slice(0, 10))
      if (j !== undefined) signups[j].count++
    }

    // Топ-5 сообществ по числу участников и топ-5 пользователей по числу сообщений.
    const [topServersRaw, topUsersRaw] = await Promise.all([
      prisma.server.findMany({
        take: 5,
        orderBy: { memberships: { _count: 'desc' } },
        select: { id: true, name: true, _count: { select: { memberships: true, channels: true } } }
      }),
      prisma.user.findMany({
        take: 5,
        orderBy: { messages: { _count: 'desc' } },
        select: { id: true, username: true, displayName: true, _count: { select: { messages: true } } }
      })
    ])

    return reply.send({
      totals: { users, servers, channels, messages, dms, discussions, posts, events },
      usersNew7,
      usersNew30,
      messages7,
      activeDay,
      activeWeek,
      bannedActive,
      reportsOpen,
      signups,
      topServers: topServersRaw.map((s) => ({
        id: s.id,
        name: s.name,
        members: s._count.memberships,
        channels: s._count.channels
      })),
      topUsers: topUsersRaw.map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        messages: u._count.messages
      }))
    })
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

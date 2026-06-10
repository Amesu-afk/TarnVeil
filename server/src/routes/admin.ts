import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader, isAdmin } from '../lib/auth'

// Роуты модерации — доступны только глобальному администратору (см. ADMIN_USERS в .env).
export async function adminRoutes(app: FastifyInstance) {
  // Список всех пользователей с краткой статистикой — чтобы было кого/что модерировать
  app.get('/admin/users', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        username: true,
        createdAt: true,
        _count: { select: { messages: true, ownedServers: true, memberships: true } }
      }
    })
    return reply.send({ users })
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
    return reply.send({ ok: true })
  })
}

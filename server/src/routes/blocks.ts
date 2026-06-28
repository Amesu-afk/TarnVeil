import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader } from '../lib/auth'
import { emitToUser } from '../lib/realtime'
import { purgeDmConversation } from '../lib/dmCleanup'

const USER_SELECT = { id: true, username: true, displayName: true, avatarUrl: true }

export async function blocksRoutes(app: FastifyInstance) {
  // Список заблокированных мной пользователей
  app.get('/blocks', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const rows = await prisma.block.findMany({
      where: { blockerId: user.userId },
      orderBy: { createdAt: 'desc' },
      select: { blocked: { select: USER_SELECT } }
    })
    return reply.send({ blocked: rows.map((r) => r.blocked) })
  })

  // Заблокировать пользователя. Заодно убираем дружбу и заявки в обе стороны —
  // заблокированный не должен оставаться в списке друзей.
  app.post('/blocks/:userId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { userId } = request.params as { userId: string }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя заблокировать себя' })

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })

    await prisma.block.upsert({
      where: { blockerId_blockedId: { blockerId: user.userId, blockedId: userId } },
      create: { blockerId: user.userId, blockedId: userId },
      update: {}
    })
    await prisma.friendship.deleteMany({
      where: {
        OR: [
          { requesterId: user.userId, addresseeId: userId },
          { requesterId: userId, addresseeId: user.userId }
        ]
      }
    })
    await purgeDmConversation(user.userId, userId)
    emitToUser(userId, 'friend_update', {})
    emitToUser(user.userId, 'friend_update', {})
    return reply.send({ ok: true })
  })

  // Разблокировать
  app.delete('/blocks/:userId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { userId } = request.params as { userId: string }
    await prisma.block.deleteMany({ where: { blockerId: user.userId, blockedId: userId } })
    return reply.send({ ok: true })
  })
}

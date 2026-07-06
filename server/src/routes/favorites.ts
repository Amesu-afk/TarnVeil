import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { emitToUser } from '../lib/realtime'
import { requireActiveUser } from '../lib/requireActiveUser'

// Избранное (друзья/сообщества, плоский набор id — как раньше был localStorage Set<string>).
export async function favoritesRoutes(app: FastifyInstance) {
  app.get('/favorites', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const rows = await prisma.favorite.findMany({ where: { userId: user.userId }, select: { targetId: true } })
    return reply.send({ favorites: rows.map((r) => r.targetId) })
  })

  app.post('/favorites/:targetId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { targetId } = request.params as { targetId: string }
    await prisma.favorite.upsert({
      where: { userId_targetId: { userId: user.userId, targetId } },
      create: { userId: user.userId, targetId },
      update: {}
    })
    emitToUser(user.userId, 'favorites_update', {})
    return reply.send({ ok: true })
  })

  app.delete('/favorites/:targetId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { targetId } = request.params as { targetId: string }
    await prisma.favorite.deleteMany({ where: { userId: user.userId, targetId } })
    emitToUser(user.userId, 'favorites_update', {})
    return reply.send({ ok: true })
  })
}

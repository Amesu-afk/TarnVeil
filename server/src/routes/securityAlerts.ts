import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { requireActiveUser } from '../lib/requireActiveUser'

// Оповещения безопасности в колокольчике: «в аккаунт вошли с такого-то устройства».
// «Просмотрено» — курсор User.securityAlertsSeenAt, ровно как у объявлений.
export async function securityAlertRoutes(app: FastifyInstance) {
  app.get('/security-alerts', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const [alerts, me] = await Promise.all([
      prisma.securityAlert.findMany({
        where: { userId: user.userId },
        orderBy: { createdAt: 'desc' },
        take: 20
      }),
      prisma.user.findUnique({ where: { id: user.userId }, select: { securityAlertsSeenAt: true } })
    ])
    return reply.send({ alerts, seenAt: me?.securityAlertsSeenAt ?? null })
  })

  app.post('/security-alerts/seen', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    await prisma.user.update({ where: { id: user.userId }, data: { securityAlertsSeenAt: new Date() } })
    return reply.send({ ok: true })
  })
}

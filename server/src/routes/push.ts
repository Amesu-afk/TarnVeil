import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader } from '../lib/auth'

// Регистрация/снятие токенов устройств для push-уведомлений (FCM).
export async function pushRoutes(app: FastifyInstance) {
  // Привязать токен устройства к текущему пользователю (вызывается клиентом после входа)
  app.post('/push/register', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { token, platform } = (request.body ?? {}) as { token?: string; platform?: string }
    const t = (token ?? '').trim()
    if (!t) return reply.code(400).send({ error: 'Нет токена' })
    // token уникален: если устройство раньше принадлежало другому юзеру — перепривязываем
    await prisma.pushToken.upsert({
      where: { token: t },
      create: { token: t, userId: user.userId, platform: (platform ?? 'android').slice(0, 20) },
      update: { userId: user.userId }
    })
    return reply.send({ ok: true })
  })

  // Отвязать токен (при выходе из аккаунта)
  app.post('/push/unregister', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { token } = (request.body ?? {}) as { token?: string }
    const t = (token ?? '').trim()
    if (t) await prisma.pushToken.deleteMany({ where: { token: t, userId: user.userId } })
    return reply.send({ ok: true })
  })
}

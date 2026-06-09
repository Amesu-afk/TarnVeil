import type { FastifyInstance } from 'fastify'
import { AccessToken } from 'livekit-server-sdk'
import { getUserFromHeader } from '../lib/auth'

const LIVEKIT_URL = process.env.LIVEKIT_URL ?? ''
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY ?? ''
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET ?? ''

export async function livekitRoutes(app: FastifyInstance) {
  // Выдаём токен (пропуск) для входа в голосовую «комнату» LiveKit.
  // room = id голосового канала.
  app.get('/livekit/token', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { room } = request.query as { room?: string }
    if (!room) return reply.code(400).send({ error: 'Нужен параметр room' })
    if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
      return reply.code(500).send({ error: 'LiveKit не настроен на сервере' })
    }

    // Уникальный identity на каждое подключение — чтобы один пользователь
    // мог зайти с нескольких устройств без «выкидывания» предыдущего.
    const identity = `${user.username}__${Math.random().toString(36).slice(2, 8)}`
    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity,
      name: user.username,
      ttl: '2h'
    })
    at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true })

    const token = await at.toJwt()
    return reply.send({ token, url: LIVEKIT_URL })
  })
}

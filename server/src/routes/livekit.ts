import type { FastifyInstance } from 'fastify'
import { AccessToken } from 'livekit-server-sdk'
import { getUserFromHeader, isAdmin } from '../lib/auth'
import { canAccessCallRoom } from '../lib/callGrants'
import { prisma } from '../lib/prisma'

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

    // Проверяем право на комнату — иначе любой авторизованный мог бы запросить токен
    // на ЛЮБУЮ комнату (включая чужой личный звонок dmcall:* — его имя вычислимо).
    if (room.startsWith('dmcall:')) {
      // Звонок 1-на-1 / групповой: пускаем стороны пары и приглашённых (см. callGrants).
      if (!canAccessCallRoom(room, user.userId)) {
        return reply.code(403).send({ error: 'Нет доступа к этому звонку' })
      }
    } else if (room.startsWith('spatial:')) {
      // Пространственная аудио-комната сообщества: room = "spatial:<serverId>", нужен доступ участника.
      const serverId = room.slice('spatial:'.length)
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId } }
        })
        if (!member) return reply.code(403).send({ error: 'Нет доступа к этой комнате' })
      }
    } else {
      // Голосовой канал: room = id канала, нужен доступ участника сервера (или админа).
      const channel = await prisma.channel.findUnique({
        where: { id: room },
        select: { serverId: true, type: true }
      })
      if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
      if (channel.type !== 'voice') return reply.code(400).send({ error: 'Канал не является голосовым' })
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
        })
        if (!member) return reply.code(403).send({ error: 'Нет доступа к этому каналу' })
      }
    }

    // Имя/аватар кладём в metadata токена — чтобы участников группового звонка
    // (в т.ч. не наших друзей) можно было показать с именем и аватаркой.
    const profile = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { displayName: true, avatarUrl: true }
    })

    // Уникальный identity на каждое подключение — чтобы один пользователь
    // мог зайти с нескольких устройств без «выкидывания» предыдущего.
    const identity = `${user.userId}__${Math.random().toString(36).slice(2, 8)}`
    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity,
      name: user.username,
      ttl: '15m',
      metadata: JSON.stringify({
        userId: user.userId,
        username: user.username,
        displayName: profile?.displayName ?? user.username,
        avatarUrl: profile?.avatarUrl ?? null
      })
    })
    at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true })

    const token = await at.toJwt()
    return reply.send({ token, url: LIVEKIT_URL })
  })
}

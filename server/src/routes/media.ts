import type { FastifyInstance } from 'fastify'
import { authorizeMediaRoom } from '../lib/mediaAccess'
import {
  createLiveKitSession,
  createTarnMediaSession,
  mediaBackendForRoom,
} from '../lib/mediaSessions'
import { hasMediaPresence } from '../lib/mediaPresence'
import { requireActiveUser } from '../lib/requireActiveUser'

export async function mediaRoutes(app: FastifyInstance) {
  app.get('/media/session', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { room } = request.query as { room?: string }
    if (!room) return reply.code(400).send({ error: 'Нужен параметр room' })
    const authorization = await authorizeMediaRoom(room, user)
    if (!authorization.ok) {
      return reply.code(authorization.status).send({ error: authorization.error })
    }
    if (!room.startsWith('dmcall:') && !hasMediaPresence(room, user.userId)) {
      return reply.code(403).send({ error: 'Сначала войдите в голосовую комнату' })
    }

    try {
      const session = mediaBackendForRoom(room) === 'tarnmedia'
        ? createTarnMediaSession(room, user, authorization.profile)
        : await createLiveKitSession(room, user, authorization.profile)
      return reply.send(session)
    } catch (error) {
      request.log.error({ error }, 'failed to create media session')
      return reply.code(500).send({ error: error instanceof Error ? error.message : 'Не удалось создать медиа-сессию' })
    }
  })
}

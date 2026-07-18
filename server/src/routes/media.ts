import type { FastifyInstance } from 'fastify'
import { authorizeMediaRoom } from '../lib/mediaAccess'
import {
  configuredMediaBackend,
  createLiveKitSession,
  createTarnMediaSession,
} from '../lib/mediaSessions'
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

    try {
      const session = configuredMediaBackend() === 'tarnmedia'
        ? createTarnMediaSession(room, user, authorization.profile)
        : await createLiveKitSession(room, user, authorization.profile)
      return reply.send(session)
    } catch (error) {
      request.log.error({ error }, 'failed to create media session')
      return reply.code(500).send({ error: error instanceof Error ? error.message : 'Не удалось создать медиа-сессию' })
    }
  })
}

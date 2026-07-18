import type { FastifyInstance } from 'fastify'
import { authorizeMediaRoom } from '../lib/mediaAccess'
import { createLiveKitSession } from '../lib/mediaSessions'
import { requireActiveUser } from '../lib/requireActiveUser'

// Compatibility endpoint used by already released clients. New clients obtain
// the selected backend through /media/session.
export async function livekitRoutes(app: FastifyInstance) {
  app.get('/livekit/token', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { room } = request.query as { room?: string }
    if (!room) return reply.code(400).send({ error: 'Нужен параметр room' })
    const authorization = await authorizeMediaRoom(room, user)
    if (!authorization.ok) {
      return reply.code(authorization.status).send({ error: authorization.error })
    }
    try {
      return reply.send(await createLiveKitSession(room, user, authorization.profile))
    } catch (error) {
      request.log.error({ error }, 'failed to create LiveKit session')
      return reply.code(500).send({ error: error instanceof Error ? error.message : 'Не удалось создать медиа-сессию' })
    }
  })
}

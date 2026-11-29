import type { FastifyInstance } from 'fastify'
import { timingSafeEqual } from 'node:crypto'
import { authorizeMediaRoom } from '../lib/mediaAccess'
import { createTarnMediaSession } from '../lib/mediaSessions'
import { hasMediaPresence } from '../lib/mediaPresence'
import { requireActiveUser } from '../lib/requireActiveUser'
import { prisma } from '../lib/prisma'
import { banActive } from '../lib/ban'

function controlAuthorized(header: string | undefined): boolean {
  const secret = process.env.TARNMEDIA_CONTROL_SECRET?.trim() ?? ''
  if (secret.length < 32 || !header?.startsWith('Bearer ')) return false
  const actual = Buffer.from(header.slice('Bearer '.length).trim())
  const expected = Buffer.from(secret)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export async function mediaRoutes(app: FastifyInstance) {
  // TarnMedia calls this over loopback while accepting a WebSocket. JWT
  // signature/issuer/audience are checked by the SFU; this endpoint supplies
  // the revocable part: current DB sessionVersion and active-ban state.
  app.post('/internal/tarnmedia/validate', async (request, reply) => {
    if (!controlAuthorized(request.headers.authorization)) {
      return reply.code(401).send({ error: 'Unauthorized TarnMedia control request' })
    }
    const { userId, sessionVersion, sessionId } = (request.body ?? {}) as {
      userId?: string
      sessionVersion?: unknown
      sessionId?: unknown
    }
    if (!userId || typeof sessionVersion !== 'number' || !Number.isInteger(sessionVersion) || sessionVersion < 0 ||
        typeof sessionId !== 'string' || !sessionId) {
      return reply.code(400).send({ error: 'Invalid TarnMedia session validation request' })
    }
    const [user, session] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { sessionVersion: true, bannedAt: true, bannedUntil: true }
      }),
      prisma.session.findUnique({ where: { id: sessionId }, select: { userId: true } })
    ])
    if (!user || !session || session.userId !== userId || banActive(user) || user.sessionVersion !== sessionVersion) {
      return reply.code(403).send({ error: 'TarnMedia session is no longer active' })
    }
    return reply.code(204).send()
  })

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
      return reply.send(createTarnMediaSession(room, user, authorization.profile))
    } catch (error) {
      request.log.error({ error }, 'failed to create media session')
      return reply.code(500).send({ error: error instanceof Error ? error.message : 'Не удалось создать медиа-сессию' })
    }
  })
}

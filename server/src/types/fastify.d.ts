import type { ActiveUser } from '../lib/requireActiveUser'

declare module 'fastify' {
  interface FastifyRequest {
    user?: ActiveUser
  }
}

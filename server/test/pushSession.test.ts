import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

describe('push-токены привязаны к сессии устройства', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('register сохраняет sessionId текущего входа', async () => {
    const token = `push-session-${Date.now()}`
    const res = await app.inject({
      method: 'POST',
      url: '/push/register',
      headers: authHeader(user),
      payload: { token, platform: 'android' }
    })
    expect(res.statusCode).toBe(200)
    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } })
    expect(await prisma.pushToken.findUniqueOrThrow({ where: { token } })).toMatchObject({
      userId: user.id,
      sessionId: session.id
    })
  })

  it('завершение сессии каскадно удаляет push-токены устройства', async () => {
    const token = `push-revoked-${Date.now()}`
    await app.inject({
      method: 'POST',
      url: '/push/register',
      headers: authHeader(user),
      payload: { token, platform: 'android' }
    })
    const session = await prisma.session.findFirstOrThrow({ where: { userId: user.id } })
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/auth/sessions/${session.id}`,
      headers: authHeader(user)
    })
    expect(revoked.statusCode).toBe(200)
    expect(await prisma.pushToken.count({ where: { userId: user.id } })).toBe(0)
  })
})

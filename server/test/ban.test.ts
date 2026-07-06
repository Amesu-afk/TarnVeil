import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD } from './helpers'

describe('забаненный пользователь', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('после бана /auth/me и /servers отвечают 403 code:banned, а не пропускают по старому токену', async () => {
    const user = await registerUser(app)

    // Токен уже выдан регистрацией — проверяем, что бан ЗАДНИМ ЧИСЛОМ обесценивает
    // уже выпущенный JWT, а не только блокирует будущие входы (см. requireActiveUser.ts).
    await prisma.user.update({
      where: { id: user.id },
      data: { bannedAt: new Date(), bannedUntil: null, bannedReason: 'test-ban' }
    })

    const meRes = await app.inject({ method: 'GET', url: '/auth/me', headers: authHeader(user) })
    expect(meRes.statusCode).toBe(403)
    expect((meRes.json() as { code?: string }).code).toBe('banned')

    const serversRes = await app.inject({ method: 'GET', url: '/servers', headers: authHeader(user) })
    expect(serversRes.statusCode).toBe(403)
    expect((serversRes.json() as { code?: string }).code).toBe('banned')
  })

  it('/auth/login тоже отказывает забаненному, с тем же кодом', async () => {
    const user = await registerUser(app)
    await prisma.user.update({
      where: { id: user.id },
      data: { bannedAt: new Date(), bannedUntil: null, bannedReason: 'test-ban' }
    })

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: user.username, password: TEST_PASSWORD }
    })
    expect(res.statusCode).toBe(403)
    expect((res.json() as { code?: string }).code).toBe('banned')
  })
})

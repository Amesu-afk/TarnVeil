import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

describe('удаление аккаунта', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('неверный пароль подтверждения → аккаунт не удаляется', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/delete',
      headers: authHeader(user),
      payload: { password: 'совсем-не-тот-пароль' }
    })
    expect(res.statusCode).toBe(400)
    expect(await prisma.user.findUnique({ where: { id: user.id } })).not.toBeNull()
  })

  it('верный пароль удаляет пользователя из БД, старый токен перестаёт работать', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/delete',
      headers: authHeader(user),
      payload: { password: TEST_PASSWORD }
    })
    expect(res.statusCode).toBe(200)
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toBeNull()

    const meRes = await app.inject({ method: 'GET', url: '/auth/me', headers: authHeader(user) })
    expect(meRes.statusCode).toBe(401)
  })
})

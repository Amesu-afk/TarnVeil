import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, promoteToGlobalAdmin, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

describe('глобальная роль администратора', () => {
  let app: FastifyInstance
  let legacyNamedUser: TestUser
  const originalAdminUsers = process.env.ADMIN_USERS

  beforeAll(async () => {
    app = await makeApp()
    await prisma.user.deleteMany({ where: { username: 'legacy-admin' } })
    legacyNamedUser = await registerUser(app, { username: 'legacy-admin' })
  })

  afterAll(async () => {
    if (originalAdminUsers === undefined) delete process.env.ADMIN_USERS
    else process.env.ADMIN_USERS = originalAdminUsers
    await closeApp(app)
  })

  it('не выдаёт права только из совпадения с legacy ADMIN_USERS', async () => {
    process.env.ADMIN_USERS = legacyNamedUser.username
    const res = await app.inject({ method: 'GET', url: '/admin/users', headers: authHeader(legacyNamedUser) })
    expect(res.statusCode).toBe(403)
  })

  it('берёт роль из БД даже для токена, выданного до повышения', async () => {
    await promoteToGlobalAdmin(legacyNamedUser)
    const res = await app.inject({ method: 'GET', url: '/admin/users', headers: authHeader(legacyNamedUser) })
    expect(res.statusCode).toBe(200)
  })

  it('не позволяет глобальному администратору снять роль удалением своего аккаунта', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/delete',
      headers: authHeader(legacyNamedUser),
      payload: { password: TEST_PASSWORD }
    })
    expect(res.statusCode).toBe(403)
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, promoteToGlobalAdmin, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

describe('глобальная роль администратора', () => {
  let app: FastifyInstance
  let legacyNamedUser: TestUser
  let resetTarget: TestUser
  const originalAdminUsers = process.env.ADMIN_USERS

  beforeAll(async () => {
    app = await makeApp()
    await prisma.user.deleteMany({ where: { username: 'legacy-admin' } })
    legacyNamedUser = await registerUser(app, { username: 'legacy-admin' })
    resetTarget = await registerUser(app)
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

  it('задаёт временный пароль, отзывает сессии и требует немедленной замены', async () => {
    await promoteToGlobalAdmin(legacyNamedUser)
    const oldPublicKey = 'b2xkLXB1YmxpYy1rZXk='
    const oldEncryptedPrivateKey = 'b2xkLWVuY3J5cHRlZC1wcml2YXRlLWtleQ=='
    const rewrappedPrivateKey = 'cmV3cmFwcGVkLXByaXZhdGUta2V5'
    await prisma.user.update({
      where: { id: resetTarget.id },
      data: { pubKey: oldPublicKey, encPrivKey: oldEncryptedPrivateKey }
    })
    const temporaryPassword = 'Temporary-reset-42!'
    const nextPassword = 'New-private-password-77!'

    const reset = await app.inject({
      method: 'POST',
      url: `/admin/users/${resetTarget.id}/reset-password`,
      headers: authHeader(legacyNamedUser),
      payload: { temporaryPassword }
    })
    expect(reset.statusCode).toBe(200)
    expect(reset.json()).toMatchObject({ ok: true, mustChangePassword: true })

    const storedAfterReset = await prisma.user.findUnique({ where: { id: resetTarget.id } })
    expect(storedAfterReset?.mustChangePassword).toBe(true)
    expect(storedAfterReset?.pubKey).toBe(oldPublicKey)
    expect(storedAfterReset?.encPrivKey).toBe(oldEncryptedPrivateKey)
    expect(await prisma.session.count({ where: { userId: resetTarget.id } })).toBe(0)

    const audit = await prisma.adminAction.findFirst({
      where: { action: 'reset_password', targetId: resetTarget.id },
      orderBy: { createdAt: 'desc' }
    })
    expect(audit?.details).not.toContain(temporaryPassword)

    const oldSession = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: authHeader(resetTarget)
    })
    expect(oldSession.statusCode).toBe(401)

    const temporaryLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: resetTarget.username, password: temporaryPassword }
    })
    expect(temporaryLogin.statusCode).toBe(200)
    const temporaryBody = temporaryLogin.json() as {
      token: string
      mediaToken: string | null
      user: { mustChangePassword: boolean }
    }
    expect(temporaryBody.user.mustChangePassword).toBe(true)
    expect(temporaryBody.mediaToken).toBeNull()

    const blockedRoute = await app.inject({
      method: 'GET',
      url: '/friends',
      headers: { authorization: `Bearer ${temporaryBody.token}` }
    })
    expect(blockedRoute.statusCode).toBe(403)
    expect(blockedRoute.json()).toMatchObject({ code: 'password_change_required' })

    const samePassword = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: { authorization: `Bearer ${temporaryBody.token}` },
      payload: { currentPassword: temporaryPassword, newPassword: temporaryPassword }
    })
    expect(samePassword.statusCode).toBe(400)

    const changed = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: { authorization: `Bearer ${temporaryBody.token}` },
      payload: {
        currentPassword: temporaryPassword,
        newPassword: nextPassword,
        encPrivKey: rewrappedPrivateKey
      }
    })
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({ user: { mustChangePassword: false } })
    const storedAfterChange = await prisma.user.findUnique({ where: { id: resetTarget.id } })
    expect(storedAfterChange?.pubKey).toBe(oldPublicKey)
    expect(storedAfterChange?.encPrivKey).toBe(rewrappedPrivateKey)

    const newLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: resetTarget.username, password: nextPassword }
    })
    expect(newLogin.statusCode).toBe(200)
    expect(newLogin.json()).toMatchObject({ user: { mustChangePassword: false } })
  })
})

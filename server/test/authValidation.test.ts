import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

describe('проверка JSON в авторизации', () => {
  let app: FastifyInstance
  let user: TestUser
  beforeAll(async () => { app = await makeApp(); user = await registerUser(app) })
  afterAll(async () => { await closeApp(app) })

  it.each([
    ['/auth/register', { username: 123, password: 'Audit-Test!' }],
    ['/auth/register', { username: 'valid_user', password: { value: 'Audit-Test!' } }],
    ['/auth/login', { username: [], password: 'Audit-Test!' }],
    ['/auth/guest', { password: true }],
    ['/auth/recover', { username: 'valid_user', recoveryVerifier: {}, newPassword: 'Audit-Test!' }],
    ['/auth/display-name', { displayName: 123 }],
    ['/auth/bio', { bio: [] }],
    ['/auth/avatar', { url: {} }],
    ['/auth/notification-prefs', { dndEnabled: 'false' }],
    ['/auth/change-password', { currentPassword: [], newPassword: 'Audit-Test!' }],
    ['/auth/claim', { username: [], password: 'Audit-Test!' }],
    ['/auth/delete', { password: {} }],
    ['/auth/login', ['not', 'an', 'object']],
  ])('отвергает неверные типы в %s без внутренней диагностики', async (url, payload) => {
    const response = await app.inject({ method: 'POST', url, headers: authHeader(user), payload })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toBeTruthy()
    expect(response.body).not.toMatch(/prisma|trim is not|src[\\/]|findUnique/i)
  })

  it('не раскрывает внутреннее исключение клиента API', async () => {
    const probe = await makeApp()
    probe.get('/test-failure', () => { throw new Error('secret /src/private.ts:42') })
    const response = await probe.inject({ method: 'GET', url: '/test-failure' })
    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual({ error: 'Внутренняя ошибка сервера' })
    await closeApp(probe)
  })
})

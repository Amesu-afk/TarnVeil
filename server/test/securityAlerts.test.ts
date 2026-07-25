import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

interface AlertsBody {
  alerts: { id: string; kind: string; device: string; ip: string | null; createdAt: string }[]
  seenAt: string | null
}

describe('оповещения о входе в аккаунт', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await prisma.securityAlert.deleteMany({ where: { userId: user.id } })
    await closeApp(app)
  })

  it('без токена список закрыт', async () => {
    const res = await app.inject({ method: 'GET', url: '/security-alerts' })
    expect(res.statusCode).toBe(401)
  })

  it('регистрация сама по себе оповещения не создаёт', async () => {
    const res = await app.inject({ method: 'GET', url: '/security-alerts', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    expect((res.json() as AlertsBody).alerts).toHaveLength(0)
  })

  it('вход по паролю оставляет след с устройством', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0 Safari/537.36' },
      payload: { username: user.username, password: TEST_PASSWORD }
    })
    expect(login.statusCode).toBe(200)

    // Оповещение пишется не блокируя ответ (void reportNewLogin) — ждём его появления.
    let alerts: AlertsBody['alerts'] = []
    for (let attempt = 0; attempt < 20 && alerts.length === 0; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      const res = await app.inject({ method: 'GET', url: '/security-alerts', headers: authHeader(user) })
      alerts = (res.json() as AlertsBody).alerts
    }

    expect(alerts).toHaveLength(1)
    expect(alerts[0].kind).toBe('new_login')
    expect(alerts[0].device).toBe('Chrome на Windows')
  })

  it('неудачный вход следа не оставляет', async () => {
    const before = await prisma.securityAlert.count({ where: { userId: user.id } })
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: user.username, password: 'неверный-пароль' }
    })
    expect(res.statusCode).toBe(401)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await prisma.securityAlert.count({ where: { userId: user.id } })).toBe(before)
  })

  it('курсор «просмотрено» двигается и переживает перечитывание', async () => {
    const seen = await app.inject({ method: 'POST', url: '/security-alerts/seen', headers: authHeader(user) })
    expect(seen.statusCode).toBe(200)

    const res = await app.inject({ method: 'GET', url: '/security-alerts', headers: authHeader(user) })
    const body = res.json() as AlertsBody
    expect(body.seenAt).not.toBeNull()
    // Всё, что уже есть, теперь считается просмотренным — бейдж в колокольчике погаснет.
    expect(body.alerts.every((a) => new Date(a.createdAt) <= new Date(body.seenAt!))).toBe(true)
  })
})

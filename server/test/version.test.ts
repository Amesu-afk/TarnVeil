import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

interface VersionBody {
  version: string
  commit: string | null
  startedAt: string
}

describe('версия сборки (/version)', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('без токена — 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/version' })
    expect(res.statusCode).toBe(401)
  })

  it('отдаёт версию клиента, коммит и момент старта', async () => {
    const res = await app.inject({ method: 'GET', url: '/version', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as VersionBody

    // Версия берётся из client/package.json — «1.8.0», а не 0.0.0 серверного пакета.
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/)

    // DEPLOYED_COMMIT кладёт deploy.sh только на сервере: локально ожидаем null,
    // на проде — короткий хэш. Тест допускает оба состояния, но не мусор.
    expect(body.commit === null || /^[0-9a-f]{7}$/.test(body.commit)).toBe(true)

    expect(Number.isNaN(Date.parse(body.startedAt))).toBe(false)
    expect(Date.parse(body.startedAt)).toBeLessThanOrEqual(Date.now())
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, TEST_PASSWORD, uniqueUsername } from './helpers'

// Логины уникальны БЕЗ учёта регистра — раньше это держала только проверка в коде, и
// вход при этом требовал попасть в регистр символ в символ. Отдельный файл, а не
// дописка в auth.test.ts: у каждого файла свой счётчик rate-limit на /auth/register.
describe('логин не различает регистр', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('не даёт занять то же имя в другом регистре', async () => {
    const username = uniqueUsername('Case')
    await registerUser(app, { username })

    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { username: username.toUpperCase(), password: TEST_PASSWORD }
    })
    expect(res.statusCode).toBe(409)
    expect((res.json() as { error: string }).error).toMatch(/занято/)
  })

  it('пускает по логину в другом регистре', async () => {
    const username = uniqueUsername('Case')
    await registerUser(app, { username })

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: username.toUpperCase(), password: TEST_PASSWORD }
    })
    expect(res.statusCode).toBe(200)
    // Отдаём имя в том виде, как его завёл человек, а не нормализованное.
    expect((res.json() as { user: { username: string } }).user.username).toBe(username)
  })

  it('находит по логину в другом регистре при добавлении в друзья', async () => {
    const target = await registerUser(app, { username: uniqueUsername('Case') })
    const sender = await registerUser(app)

    const res = await app.inject({
      method: 'POST',
      url: '/friends/requests',
      headers: authHeader(sender),
      payload: { username: target.username.toUpperCase() }
    })
    expect(res.statusCode).toBe(201)
  })
})

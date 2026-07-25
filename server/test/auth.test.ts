import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { closeApp, makeApp, registerUser, TEST_PASSWORD, uniqueUsername } from './helpers'

describe('регистрация и вход', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('регистрирует нового пользователя и сразу выдаёт токен', async () => {
    const username = uniqueUsername()
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { username, password: TEST_PASSWORD }
    })
    expect(res.statusCode).toBe(201)
    const body = res.json() as { token: string; user: { username: string } }
    expect(body.token).toBeTruthy()
    expect(body.user.username).toBe(username)
  })

  it('логинит зарегистрированного пользователя и /auth/me отдаёт его же', async () => {
    const username = uniqueUsername()
    await app.inject({ method: 'POST', url: '/auth/register', payload: { username, password: TEST_PASSWORD } })

    const loginRes = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username, password: TEST_PASSWORD }
    })
    expect(loginRes.statusCode).toBe(200)
    const { token } = loginRes.json() as { token: string }

    const meRes = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${token}` }
    })
    expect(meRes.statusCode).toBe(200)
    expect((meRes.json() as { user: { username: string } }).user.username).toBe(username)
  })

  it('неверный пароль → 401', async () => {
    const user = await registerUser(app)
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: user.username, password: 'совсем-не-тот-пароль' }
    })
    expect(res.statusCode).toBe(401)
  })

  it('превышение rate-limit на /auth/login → 429 с понятным русским текстом', async () => {
    const user = await registerUser(app)

    let last = { statusCode: 0, body: '' }
    for (let i = 0; i < 11; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { username: user.username, password: 'заведомо-неверный' }
      })
      last = { statusCode: res.statusCode, body: res.body }
    }
    // Лимит /auth/login — 10 в минуту (auth.ts); 11-я попытка подряд должна упереться в лимит.
    expect(last.statusCode).toBe(429)

    // Клиент показывает поле error как есть — там должен быть русский текст со сроком
    // ожидания, а не англоязычное «Too Many Requests» от плагина.
    const body = JSON.parse(last.body) as { error: string; code: string; retryAfterSec: number }
    expect(body.code).toBe('rate_limited')
    expect(body.error).toMatch(/Слишком много попыток/)
    expect(body.error).toMatch(/\d+\s+(сек|мин)/)
    expect(body.retryAfterSec).toBeGreaterThan(0)
  })
})

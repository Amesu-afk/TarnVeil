import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

describe('курсор просмотра объявлений', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('у нового пользователя курсор не задан', async () => {
    const res = await app.inject({ method: 'GET', url: '/announcements', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { seenAt: string | null }).seenAt).toBeNull()
  })

  it('отмечает просмотренным и возвращает свежий курсор', async () => {
    const seen = await app.inject({ method: 'POST', url: '/announcements/seen', headers: authHeader(user) })
    expect(seen.statusCode).toBe(200)
    const seenAt = (seen.json() as { seenAt: string }).seenAt
    expect(seenAt).toBeTruthy()

    const res = await app.inject({ method: 'GET', url: '/announcements', headers: authHeader(user) })
    expect((res.json() as { seenAt: string | null }).seenAt).toBe(seenAt)
  })
})

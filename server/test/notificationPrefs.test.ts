import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

interface MeResponse {
  user: {
    notifyDm: boolean
    notifyMention: boolean
    notifyCall: boolean
    dndEnabled: boolean
  }
}

describe('настройки уведомлений', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('у нового пользователя дефолты: всё включено, "не беспокоить" выключено', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/me', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    const { user: u } = res.json() as MeResponse
    expect(u.notifyDm).toBe(true)
    expect(u.notifyMention).toBe(true)
    expect(u.notifyCall).toBe(true)
    expect(u.dndEnabled).toBe(false)
  })

  it('частичное обновление меняет только указанное поле', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/notification-prefs',
      headers: authHeader(user),
      payload: { dndEnabled: true }
    })
    expect(res.statusCode).toBe(200)
    const { user: u } = res.json() as MeResponse
    expect(u.dndEnabled).toBe(true)
    expect(u.notifyDm).toBe(true)
    expect(u.notifyMention).toBe(true)

    const me = await app.inject({ method: 'GET', url: '/auth/me', headers: authHeader(user) })
    expect((me.json() as MeResponse).user.dndEnabled).toBe(true)
  })

  it('можно обновить два поля разом', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/notification-prefs',
      headers: authHeader(user),
      payload: { notifyDm: false, notifyCall: false }
    })
    expect(res.statusCode).toBe(200)
    const { user: u } = res.json() as MeResponse
    expect(u.notifyDm).toBe(false)
    expect(u.notifyCall).toBe(false)
    expect(u.notifyMention).toBe(true)
    expect(u.dndEnabled).toBe(true)
  })

  // Регрессия на общий ME_SELECT: если бы /auth/display-name вернулся к своему старому
  // узкому select (без notify*/dndEnabled), клиент (onUserUpdate, который подставляет
  // ответ целиком, а не мёржит) потерял бы эти поля из памяти при первой же смене ника.
  it('ответ display-name всё равно содержит настройки уведомлений', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/display-name',
      headers: authHeader(user),
      payload: { displayName: 'Тестовый Ник' }
    })
    expect(res.statusCode).toBe(200)
    const { user: u } = res.json() as MeResponse
    expect(u.dndEnabled).toBe(true)
    expect(u.notifyDm).toBe(false)
    expect(u.notifyCall).toBe(false)
  })
})

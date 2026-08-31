import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, TEST_PASSWORD, uniqueUsername } from './helpers'

// Два разных правила, и их легко перепутать:
//   • ЗАНЯТОСТЬ имени считается БЕЗ учёта регистра — «Alice» и «alice» не могут быть
//     разными аккаунтами (за этим следит уникальный индекс на usernameLower);
//   • ВХОД регистр учитывает — логин набирают ровно так, как завели.
// Отдельный файл, а не дописка в auth.test.ts: у каждого файла свой счётчик rate-limit.
describe('регистр в логине', () => {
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

  it('на входе требует точный регистр', async () => {
    const username = uniqueUsername('Case')
    await registerUser(app, { username })

    const wrongCase = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: username.toUpperCase(), password: TEST_PASSWORD }
    })
    expect(wrongCase.statusCode).toBe(401)

    const exact = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username, password: TEST_PASSWORD }
    })
    expect(exact.statusCode).toBe(200)
    // Имя отдаём в том виде, как его завёл человек.
    expect((exact.json() as { user: { username: string } }).user.username).toBe(username)
  })

  // Поиск человека — не вход: аккаунт на нижний регистр всё равно ровно один, поэтому
  // требовать здесь точного попадания незачем.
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

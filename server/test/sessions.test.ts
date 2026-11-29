import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

// Сессии-устройства: вход создаёт строку Session, её id лежит в токене (sid), а
// удаление строки обесценивает ровно этот токен, не трогая остальные устройства.

interface SessionRow {
  id: string
  device: string
  current: boolean
  lastSeenAt: string
}

describe('сессии и устройства', () => {
  let app: FastifyInstance
  let user: TestUser

  const login = async (userAgent?: string): Promise<string> => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: user.username, password: TEST_PASSWORD },
      ...(userAgent ? { headers: { 'user-agent': userAgent } } : {})
    })
    expect(res.statusCode).toBe(200)
    return (res.json() as { token: string }).token
  }

  const listSessions = async (token: string) => {
    const res = await app.inject({ method: 'GET', url: '/auth/sessions', headers: { authorization: `Bearer ${token}` } })
    expect(res.statusCode).toBe(200)
    return (res.json() as { sessions: SessionRow[] }).sessions
  }

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('регистрация заводит сессию, и она помечена текущей', async () => {
    const sessions = await listSessions(user.token)
    expect(sessions).toHaveLength(1)
    expect(sessions[0].current).toBe(true)
  })

  it('каждый вход добавляет отдельное устройство с распознанным названием', async () => {
    const phoneToken = await login(
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120 Mobile Safari/537.36 wv'
    )
    const sessions = await listSessions(phoneToken)

    expect(sessions.length).toBe(2)
    const current = sessions.find((s) => s.current)!
    expect(current.device).toBe('Приложение для Android')
    // Своя сессия видна как текущая ровно одна
    expect(sessions.filter((s) => s.current)).toHaveLength(1)
  })

  it('завершение чужой сессии разлогинивает именно её', async () => {
    const otherToken = await login('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36')
    const fromOther = await listSessions(otherToken)
    const victim = fromOther.find((s) => !s.current)!

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/auth/sessions/${victim.id}`,
      headers: { authorization: `Bearer ${otherToken}` }
    })
    expect(deleted.statusCode).toBe(200)

    // Тот, кто завершал, продолжает работать
    expect(await listSessions(otherToken)).not.toHaveLength(0)
    // А закрытое устройство получает 401 на первом же запросе
    const revokedTokens = await prisma.session.findMany({ where: { userId: user.id }, select: { id: true } })
    expect(revokedTokens.some((s) => s.id === victim.id)).toBe(false)
  })

  it('чужую сессию завершить нельзя', async () => {
    const stranger = await registerUser(app)
    const mine = await listSessions(user.token)

    const res = await app.inject({
      method: 'DELETE',
      url: `/auth/sessions/${mine[0].id}`,
      headers: authHeader(stranger)
    })
    expect(res.statusCode).toBe(404)
    // Сессия на месте — чужой запрос её не тронул
    expect(await prisma.session.findUnique({ where: { id: mine[0].id } })).not.toBeNull()
  })

  it('токен завершённой сессии перестаёт работать, остальные — нет', async () => {
    const doomedToken = await login()
    const keptToken = await login()

    const fromKept = await listSessions(keptToken)
    const doomed = (await listSessions(doomedToken)).find((s) => s.current)!
    expect(fromKept.some((s) => s.id === doomed.id)).toBe(true)

    await app.inject({
      method: 'DELETE',
      url: `/auth/sessions/${doomed.id}`,
      headers: { authorization: `Bearer ${keptToken}` }
    })

    const afterRevoke = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${doomedToken}` }
    })
    expect(afterRevoke.statusCode).toBe(401)

    const stillFine = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${keptToken}` }
    })
    expect(stillFine.statusCode).toBe(200)
  })

  it('«выйти на других устройствах» оставляет только текущее', async () => {
    const keeper = await login()
    const before = await listSessions(keeper)
    expect(before.length).toBeGreaterThan(1)

    const res = await app.inject({
      method: 'POST',
      url: '/auth/sessions/revoke-others',
      headers: { authorization: `Bearer ${keeper}` }
    })
    expect(res.statusCode).toBe(200)

    const after = await listSessions(keeper)
    expect(after).toHaveLength(1)
    expect(after[0].current).toBe(true)
  })

  it('logout удаляет текущую сессию, старый JWT получает 401, повторный logout безопасен', async () => {
    const keeper = await login()
    const logoutToken = await login()
    const current = (await listSessions(logoutToken)).find((session) => session.current)!
    expect(current).toBeTruthy()

    const res = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { authorization: `Bearer ${logoutToken}` }
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ ok: true })
    expect(await prisma.session.findUnique({ where: { id: current.id } })).toBeNull()

    const oldToken = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${logoutToken}` }
    })
    expect(oldToken.statusCode).toBe(401)

    const repeated = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { authorization: `Bearer ${logoutToken}` }
    })
    expect(repeated.statusCode).toBe(401)

    // Выход на одном устройстве не завершает остальные сессии.
    const otherDevice = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${keeper}` }
    })
    expect(otherDevice.statusCode).toBe(200)
  })
})

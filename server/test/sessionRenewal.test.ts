import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import jwt from 'jsonwebtoken'
import { closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'
import { TOKEN_TTL_DAYS } from '../src/lib/auth'

// Токен продлевается скольжением: раньше он жил 7 дней без продления, и каждого
// выкидывало на вход раз в неделю, а гость без пароля терял аккаунт насовсем.

const DAY_S = 24 * 60 * 60

// Тот же токен, но выпущенный `daysAgo` дней назад, — как будто человек вошёл давно.
function issuedDaysAgo(token: string, daysAgo: number): string {
  const { userId, username, sessionVersion, sid } = jwt.decode(token) as Record<string, unknown>
  const iat = Math.floor(Date.now() / 1000) - daysAgo * DAY_S
  return jwt.sign({ userId, username, sessionVersion, sid, iat }, process.env.JWT_SECRET!, { expiresIn: `${TOKEN_TTL_DAYS}d` })
}

describe('продление сессии', () => {
  let app: FastifyInstance
  let user: TestUser

  const get = (url: string, token: string) =>
    app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('свежий токен не продлевает', async () => {
    const res = await get('/auth/me', user.token)
    expect(res.statusCode).toBe(200)
    expect(res.json().renewedToken).toBeUndefined()
  })

  it('токен старше суток продлевает на полный срок в той же сессии', async () => {
    const old = issuedDaysAgo(user.token, 2)
    const res = await get('/auth/me', old)
    expect(res.statusCode).toBe(200)
    const renewed = res.json().renewedToken as string
    expect(typeof renewed).toBe('string')

    const before = jwt.decode(old) as { sid: string }
    const after = jwt.decode(renewed) as { sid: string; exp: number }
    expect(after.sid).toBe(before.sid)
    expect(after.exp * 1000 - Date.now()).toBeGreaterThan((TOKEN_TTL_DAYS - 1) * DAY_S * 1000)
    expect((await get('/auth/me', renewed)).statusCode).toBe(200)
  })

  it('фоновое обновление медиа-токена тоже продлевает', async () => {
    const res = await get('/auth/media-token', issuedDaysAgo(user.token, 3))
    expect(res.statusCode).toBe(200)
    expect(typeof res.json().renewedToken).toBe('string')
  })

  it('завершённую сессию не продлевает', async () => {
    const other = await registerUser(app)
    const old = issuedDaysAgo(other.token, 2)
    const { sid } = jwt.decode(old) as { sid: string }
    await prisma.session.delete({ where: { id: sid } })
    const res = await get('/auth/me', old)
    expect(res.statusCode).toBe(401)
    expect(res.json().renewedToken).toBeUndefined()
  })

  it('гость переживает неделю: его сессия продлевается, как и любая другая', async () => {
    const created = await app.inject({ method: 'POST', url: '/auth/guest', payload: { password: TEST_PASSWORD } })
    const { token } = created.json() as { token: string }
    const res = await get('/auth/me', issuedDaysAgo(token, 8))
    expect(res.statusCode).toBe(200)
    expect(typeof res.json().renewedToken).toBe('string')
  })
})

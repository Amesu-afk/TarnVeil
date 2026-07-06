import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'

describe('приглашения в сообщество', () => {
  let app: FastifyInstance
  let owner: TestUser
  let userA: TestUser
  let userB: TestUser
  let serverId: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    userA = await registerUser(app)
    userB = await registerUser(app)

    const createRes = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Сообщество с приглашениями' }
    })
    serverId = (createRes.json() as { server: { id: string } }).server.id
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('несуществующий код приглашения → 404', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/invites/no-such-code/join',
      headers: authHeader(userA)
    })
    expect(res.statusCode).toBe(404)
  })

  it('истёкшее приглашение отклоняется', async () => {
    // expiresIn — секунды от текущего момента; отрицательное значение даёт "истекло в прошлом"
    // без прямого похода в Prisma — так же, как реальный клиент создаёт длинную/короткую ссылку.
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: { expiresIn: -10 }
    })
    const { code } = inviteRes.json() as { code: string }

    const joinRes = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userA)
    })
    expect(joinRes.statusCode).toBe(403)
  })

  it('приглашение с maxUses:1 пропускает первого и отклоняет второго', async () => {
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: { maxUses: 1 }
    })
    const { code } = inviteRes.json() as { code: string }

    const firstJoin = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userA)
    })
    expect(firstJoin.statusCode).toBe(200)
    expect((firstJoin.json() as { server: { id: string } }).server.id).toBe(serverId)

    const secondJoin = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userB)
    })
    expect(secondJoin.statusCode).toBe(403)
  })
})

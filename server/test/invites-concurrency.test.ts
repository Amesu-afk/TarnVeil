import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Отдельный файл (не invites.test.ts) — своя свежая пачка регистраций, чтобы не упереться
// в лимит /auth/register (5/5мин, см. helpers.ts). Настоящая конкурентность: несколько
// app.inject() параллельно в одном it(), а не последовательно как в invites.test.ts —
// именно так воспроизводится гонка check-then-increment, которую ловит фикс в data.ts.
describe('приглашения — гонка uses/maxUses', () => {
  let app: FastifyInstance
  let owner: TestUser
  let userA: TestUser
  let userB: TestUser
  let userC: TestUser
  let serverId: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    userA = await registerUser(app)
    userB = await registerUser(app)
    userC = await registerUser(app)

    const createRes = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Сообщество для гонки инвайтов' }
    })
    serverId = (createRes.json() as { server: { id: string } }).server.id
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('два разных пользователя одновременно бьют в maxUses:1 — ровно один успех, uses не превышает лимит', async () => {
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: { maxUses: 1 }
    })
    const { code } = inviteRes.json() as { code: string }

    const [r1, r2] = await Promise.all([
      app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(userA) }),
      app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(userB) })
    ])
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 403])

    const invite = await prisma.invite.findUnique({ where: { code } })
    expect(invite?.uses).toBe(1)
  })

  it('один пользователь одновременно кликает дважды — идемпотентно, инвайт тратится один раз', async () => {
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: { maxUses: 2 }
    })
    const { code } = inviteRes.json() as { code: string }

    const [r1, r2] = await Promise.all([
      app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(userC) }),
      app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(userC) })
    ])
    expect(r1.statusCode).toBe(200)
    expect(r2.statusCode).toBe(200)

    const invite = await prisma.invite.findUnique({ where: { code } })
    expect(invite?.uses).toBe(1)

    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: userC.id, serverId } }
    })
    expect(membership).not.toBeNull()
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

describe('приглашения в сообщество', () => {
  let app: FastifyInstance
  let owner: TestUser
  let userA: TestUser
  let userB: TestUser
  let serverId: string
  let publicChannelId: string
  let privateChannelId: string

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
    const publicChannel = await prisma.channel.create({
      data: { name: 'Публичный', type: 'text', isPrivate: false, serverId },
    })
    const privateChannel = await prisma.channel.create({
      data: { name: 'Приватный', type: 'text', isPrivate: true, serverId },
    })
    publicChannelId = publicChannel.id
    privateChannelId = privateChannel.id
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
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: { expiresIn: 60 }
    })
    const { code } = inviteRes.json() as { code: string }
    // Сдвигаем срок в прошлое напрямую: отрицательный expiresIn теперь отклоняется
    // валидацией, а не создаёт «уже истёкшее» приглашение.
    await prisma.invite.update({ where: { code }, data: { expiresAt: new Date(Date.now() - 10_000) } })

    const joinRes = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userA)
    })
    expect(joinRes.statusCode).toBe(403)
  })

  it('отклоняет отрицательные и дробные параметры приглашения', async () => {
    for (const payload of [{ expiresIn: -10 }, { maxUses: -5 }, { maxUses: 1.5 }]) {
      const res = await app.inject({
        method: 'POST',
        url: `/servers/${serverId}/invites`,
        headers: authHeader(owner),
        payload
      })
      expect(res.statusCode).toBe(400)
    }
    expect(await prisma.invite.count({ where: { serverId, maxUses: { lt: 0 } } })).toBe(0)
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

  it('join-ответ скрывает приватные каналы от нового и существующего участника', async () => {
    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: {},
    })
    const { code } = inviteRes.json() as { code: string }

    const firstJoin = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userB),
    })
    expect(firstJoin.statusCode).toBe(200)
    expect((firstJoin.json() as { server: { channels: Array<{ id: string }> } }).server.channels.map((channel) => channel.id))
      .toEqual([publicChannelId])

    // Повторный join идемпотентен, но не должен раскрыть канал по membership-факту.
    const repeatedJoin = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userB),
    })
    expect(repeatedJoin.statusCode).toBe(200)
    expect((repeatedJoin.json() as { server: { channels: Array<{ id: string }> } }).server.channels.map((channel) => channel.id))
      .toEqual([publicChannelId])

    const promoted = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${userB.id}/role`,
      headers: authHeader(owner),
      payload: { role: 'moderator' },
    })
    expect(promoted.statusCode).toBe(200)
    const moderatorJoin = await app.inject({
      method: 'POST',
      url: `/invites/${code}/join`,
      headers: authHeader(userB),
    })
    expect(moderatorJoin.statusCode).toBe(200)
    expect((moderatorJoin.json() as { server: { channels: Array<{ id: string }> } }).server.channels.map((channel) => channel.id))
      .toEqual([publicChannelId, privateChannelId])
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Лента Главной одним запросом: права — тот же предикат, что у списка
// обсуждений сообщества (членство + принятый онбординг), счётчики точны.
describe('GET /discussions/recent', () => {
  let app: FastifyInstance
  let owner: TestUser
  let accepted: TestUser
  let pending: TestUser
  let outsider: TestUser
  let serverId: string
  let firstId: string
  let secondId: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    accepted = await registerUser(app)
    pending = await registerUser(app)
    outsider = await registerUser(app)

    const created = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Сервер ленты' }
    })
    expect(created.statusCode).toBe(201)
    serverId = (created.json() as { server: { id: string } }).server.id

    // Стартовое обсуждение сервера — первое в ленте, второе создаём после паузы,
    // чтобы updatedAt разошлись по времени и порядок был детерминированным.
    const first = await prisma.discussion.findFirstOrThrow({ where: { serverId }, select: { id: true } })
    firstId = first.id
    await prisma.post.create({
      data: { discussionId: firstId, authorId: owner.id, content: 'Превью первого поста' }
    })
    await new Promise((resolve) => setTimeout(resolve, 15))
    const second = await prisma.discussion.create({
      data: { serverId, title: 'Свежая тема', authorId: owner.id },
      select: { id: true }
    })
    secondId = second.id

    await prisma.server.update({ where: { id: serverId }, data: { onboardingEnabled: true } })
    await prisma.membership.create({ data: { userId: accepted.id, serverId, rulesAccepted: true } })
    // rulesAccepted: false по умолчанию — онбординг не пройден.
    await prisma.membership.create({ data: { userId: pending.id, serverId } })
  })

  afterAll(async () => {
    if (serverId) await prisma.server.delete({ where: { id: serverId } })
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, accepted.id, pending.id, outsider.id] } } })
    await closeApp(app)
  })

  it('отдаёт свежие сверху, превью первого поста и точный счётчик', async () => {
    const res = await app.inject({ method: 'GET', url: '/discussions/recent?limit=10', headers: authHeader(owner) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      discussions: Array<{ id: string; serverId: string; serverName: string; preview: string; title: string }>
      counts: Record<string, number>
    }
    expect(body.discussions.map((d) => d.id)).toEqual([secondId, firstId])
    expect(body.discussions[1]).toMatchObject({
      serverId,
      serverName: 'Сервер ленты',
      preview: 'Превью первого поста'
    })
    expect(body.counts).toEqual({ [serverId]: 2 })
  })

  it('уважает limit', async () => {
    const res = await app.inject({ method: 'GET', url: '/discussions/recent?limit=1', headers: authHeader(owner) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { discussions: unknown[] }
    expect(body.discussions).toHaveLength(1)
  })

  it('принявший правила участник видит ленту, не принявший — нет', async () => {
    const acceptedRes = await app.inject({ method: 'GET', url: '/discussions/recent', headers: authHeader(accepted) })
    expect(acceptedRes.statusCode).toBe(200)
    expect((acceptedRes.json() as { discussions: unknown[] }).discussions).toHaveLength(2)

    const pendingRes = await app.inject({ method: 'GET', url: '/discussions/recent', headers: authHeader(pending) })
    expect(pendingRes.statusCode).toBe(200)
    expect(pendingRes.json()).toEqual({ discussions: [], counts: {} })
  })

  it('не участник ленту не видит', async () => {
    const res = await app.inject({ method: 'GET', url: '/discussions/recent', headers: authHeader(outsider) })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ discussions: [], counts: {} })
  })
})

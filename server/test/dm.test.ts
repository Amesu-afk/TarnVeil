import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

describe('приватность личных сообщений', () => {
  let app: FastifyInstance
  let userA: TestUser
  let userB: TestUser
  let outsider: TestUser
  let messageId: string

  beforeAll(async () => {
    app = await makeApp()
    userA = await registerUser(app)
    userB = await registerUser(app)
    outsider = await registerUser(app)

    // HTTP не создаёт личные сообщения (это идёт через Socket.IO — вне охвата этих
    // серверных тестов), поэтому переписку заводим напрямую через Prisma и проверяем
    // только контроль доступа на существующих HTTP-роутах чтения/закрепления.
    const msg = await prisma.directMessage.create({
      data: { senderId: userA.id, recipientId: userB.id, content: 'секретное сообщение A→B' }
    })
    messageId = msg.id
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('участники видят переписку между собой', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/dm/${userB.id}/messages`,
      headers: authHeader(userA)
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { messages: { content: string }[] }
    expect(body.messages).toHaveLength(1)
    expect(body.messages[0].content).toBe('секретное сообщение A→B')
  })

  it('посторонний, запросив "свою переписку" с userA, не видит переписку userA↔userB', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/dm/${userA.id}/messages`,
      headers: authHeader(outsider)
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { messages: unknown[] }
    expect(body.messages).toHaveLength(0)
  })

  it('посторонний не может закрепить чужое сообщение (IDOR)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/dm/messages/${messageId}/pin`,
      headers: authHeader(outsider)
    })
    expect(res.statusCode).toBe(403)
  })

  it('участник переписки может закрепить сообщение', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/dm/messages/${messageId}/pin`,
      headers: authHeader(userB)
    })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { pinned: boolean }).pinned).toBe(true)
  })
})

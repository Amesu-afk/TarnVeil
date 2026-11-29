import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

const E2EE_CONTENT = 'e2e:v1:' + Buffer.alloc(64).toString('base64')

describe('Android notification inline reply', () => {
  let app: FastifyInstance
  let sender: TestUser
  let recipient: TestUser
  let outsider: TestUser

  beforeAll(async () => {
    app = await makeApp()
    sender = await registerUser(app)
    recipient = await registerUser(app)
    outsider = await registerUser(app)
    await prisma.friendship.create({
      data: { requesterId: sender.id, addresseeId: recipient.id, status: 'accepted' }
    })
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('stores client-encrypted E2EE content without decrypting it', async () => {
    const content = E2EE_CONTENT
    const res = await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(sender),
      payload: { recipientId: recipient.id, content, clientId: 'native-reply-1' }
    })
    expect(res.statusCode).toBe(200)
    const row = await prisma.directMessage.findFirstOrThrow({
      where: { senderId: sender.id, clientId: 'native-reply-1' }
    })
    expect(row.content).toBe(content)
    expect(row.recipientId).toBe(recipient.id)
  })

  it('treats an invalid E2EE prefix as plaintext instead of storing an opaque blob', async () => {
    const content = 'e2e:v1:AAA'
    const res = await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(sender),
      payload: { recipientId: recipient.id, content, clientId: 'native-reply-invalid-prefix' }
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ message: { content } })
    const row = await prisma.directMessage.findFirstOrThrow({
      where: { senderId: sender.id, clientId: 'native-reply-invalid-prefix' }
    })
    expect(row.content).not.toBe(content)
    expect(row.content.startsWith('enc:v1:')).toBe(true)
  })

  it('rejects an invalid E2EE prefix in a secret thread', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(sender),
      payload: {
        recipientId: recipient.id,
        content: 'e2e:v1:AAA',
        thread: 'secret',
        clientId: 'native-reply-invalid-secret'
      }
    })
    expect(res.statusCode).toBe(400)
    expect(
      await prisma.directMessage.count({ where: { senderId: sender.id, clientId: 'native-reply-invalid-secret' } })
    ).toBe(0)
  })

  it('is idempotent for a repeated Android action', async () => {
    const payload = {
      recipientId: recipient.id,
      content: E2EE_CONTENT,
      clientId: 'native-reply-idempotent'
    }
    const first = await app.inject({ method: 'POST', url: '/push/reply', headers: authHeader(sender), payload })
    const second = await app.inject({ method: 'POST', url: '/push/reply', headers: authHeader(sender), payload })
    expect(first.statusCode).toBe(200)
    expect(second.statusCode).toBe(200)
    const firstBody = first.json() as { message: { id: string } }
    const secondBody = second.json() as { message: { id: string } }
    expect(firstBody.message.id).toBe(secondBody.message.id)
    expect(
      await prisma.directMessage.count({ where: { senderId: sender.id, clientId: payload.clientId } })
    ).toBe(1)
  })

  it('rejects reuse of a native client id with different content', async () => {
    const clientId = 'native-reply-conflict'
    await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(sender),
      payload: { recipientId: recipient.id, content: 'first', clientId }
    })
    const conflict = await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(sender),
      payload: { recipientId: recipient.id, content: 'second', clientId }
    })
    expect(conflict.statusCode).toBe(409)
  })

  it('rejects a reply to a non-friend', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(outsider),
      payload: { recipientId: recipient.id, content: 'hello', clientId: 'native-reply-denied' }
    })
    expect(res.statusCode).toBe(403)
  })

  // Блокировка важнее дружбы: быстрый ответ из шторки не должен оживлять
  // переписку, которую человек закрыл блоком.
  it('rejects a reply after the recipient blocked the sender', async () => {
    await prisma.block.create({ data: { blockerId: recipient.id, blockedId: sender.id } })
    const res = await app.inject({
      method: 'POST',
      url: '/push/reply',
      headers: authHeader(sender),
      payload: { recipientId: recipient.id, content: 'напишу в обход', clientId: 'native-reply-blocked' }
    })
    expect(res.statusCode).toBe(403)
    await prisma.block.deleteMany({ where: { blockerId: recipient.id, blockedId: sender.id } })
  })

  it('upgrades an existing token to the notification-actions capability', async () => {
    const token = `push-token-${Date.now()}`
    await app.inject({
      method: 'POST',
      url: '/push/register',
      headers: authHeader(sender),
      payload: { token, platform: 'android' }
    })
    const upgraded = await app.inject({
      method: 'POST',
      url: '/push/register',
      headers: authHeader(sender),
      payload: { token, platform: 'android-actions-v1' }
    })
    expect(upgraded.statusCode).toBe(200)
    expect((await prisma.pushToken.findUniqueOrThrow({ where: { token } })).platform).toBe('android-actions-v1')
  })
})

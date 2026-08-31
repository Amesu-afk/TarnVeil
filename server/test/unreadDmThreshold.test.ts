import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Порог «с какого момента считать непрочитанное» у КАЖДОГО собеседника свой (моя отметка
// о прочтении). Раньше это делал отдельный COUNT на каждого, теперь — один запрос с
// COALESCE в SQL, и именно порог легче всего потерять при такой замене.
describe('/unread считает от отметки прочтения по каждому собеседнику', () => {
  let app: FastifyInstance
  let me: TestUser
  let read: TestUser // этот диалог отметим прочитанным
  let unread: TestUser // этот не трогаем

  beforeAll(async () => {
    app = await makeApp()
    me = await registerUser(app)
    read = await registerUser(app)
    unread = await registerUser(app)

    const old = new Date('2026-01-01T00:00:00.000Z')
    await prisma.directMessage.createMany({
      data: [
        { senderId: read.id, recipientId: me.id, content: 'до отметки 1', createdAt: old },
        { senderId: read.id, recipientId: me.id, content: 'до отметки 2', createdAt: old },
        { senderId: unread.id, recipientId: me.id, content: 'чужой диалог', createdAt: old },
      ]
    })
  })

  afterAll(async () => {
    await prisma.directMessage.deleteMany({ where: { recipientId: me.id } })
    await prisma.readState.deleteMany({ where: { userId: me.id } })
    await closeApp(app)
  })

  it('до отметки считает всё, после — только то, что пришло позже', async () => {
    const before = await app.inject({ method: 'GET', url: '/unread', headers: authHeader(me) })
    expect((before.json() as { dms: Record<string, number> }).dms[read.id]).toBe(2)

    const marked = await app.inject({
      method: 'POST',
      url: '/read',
      headers: authHeader(me),
      payload: { kind: 'dm', refId: read.id }
    })
    expect(marked.statusCode).toBe(200)

    const after = await app.inject({ method: 'GET', url: '/unread', headers: authHeader(me) })
    const dms = (after.json() as { dms: Record<string, number> }).dms
    // Прочитанный диалог пропадает из ответа целиком, а не становится нулём.
    expect(dms[read.id]).toBeUndefined()
    // Отметка по одному собеседнику не должна гасить счётчик у остальных.
    expect(dms[unread.id]).toBe(1)

    // Пришедшее ПОСЛЕ отметки снова считается.
    await prisma.directMessage.create({
      data: { senderId: read.id, recipientId: me.id, content: 'после отметки' }
    })
    const again = await app.inject({ method: 'GET', url: '/unread', headers: authHeader(me) })
    expect((again.json() as { dms: Record<string, number> }).dms[read.id]).toBe(1)
  })
})

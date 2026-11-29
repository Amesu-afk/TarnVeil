import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

const mocks = vi.hoisted(() => ({
  emitToUser: vi.fn(),
  sendPushToUser: vi.fn()
}))

vi.mock('../src/lib/realtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/realtime')>()
  return { ...actual, emitToUser: mocks.emitToUser }
})
vi.mock('../src/lib/push', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/push')>()
  return { ...actual, sendPushToUser: mocks.sendPushToUser }
})

// Упоминание раскрывает текст поста получателю, поэтому оно использует тот же
// доступ к обсуждению, что и обычное чтение: непринятый онбординг его не получает.
describe('упоминания в обсуждениях и онбординг', () => {
  let app: FastifyInstance
  let author: TestUser
  let serverId: string
  let discussionId: string
  const userIds: string[] = []
  let allowedRecipientIds: string[] = []
  let pendingRecipientId = ''

  const createUser = async (suffix: string, isGlobalAdmin = false) => {
    const username = `mention-${suffix}-${randomUUID().slice(0, 8)}`
    const user = await prisma.user.create({
      data: { username, usernameLower: username.toLowerCase(), passwordHash: 'not-used', isGlobalAdmin }
    })
    userIds.push(user.id)
    return user
  }

  beforeAll(async () => {
    app = await makeApp()
    author = await registerUser(app)
    const owner = await createUser('owner')
    const admin = await createUser('admin')
    const moderator = await createUser('moderator')
    const globalAdmin = await createUser('global-admin', true)
    const accepted = await createUser('accepted')
    const pending = await createUser('pending')
    allowedRecipientIds = [owner.id, admin.id, moderator.id, globalAdmin.id, accepted.id]
    pendingRecipientId = pending.id
    userIds.push(author.id)

    const server = await prisma.server.create({
      data: {
        name: 'Форум с онбордингом',
        ownerId: owner.id,
        onboardingEnabled: true,
        memberships: {
          create: [
            { userId: author.id, rulesAccepted: true },
            { userId: owner.id, role: 'owner', rulesAccepted: false },
            { userId: admin.id, role: 'admin', rulesAccepted: false },
            { userId: moderator.id, role: 'moderator', rulesAccepted: false },
            { userId: globalAdmin.id, role: 'member', rulesAccepted: false },
            { userId: accepted.id, role: 'member', rulesAccepted: true },
            { userId: pending.id, role: 'member', rulesAccepted: false }
          ]
        }
      },
      select: { id: true }
    })
    serverId = server.id
    const discussion = await prisma.discussion.create({
      data: { serverId, title: 'Тема для упоминаний', authorId: author.id },
      select: { id: true }
    })
    discussionId = discussion.id
  })

  beforeEach(() => {
    mocks.emitToUser.mockClear()
    mocks.sendPushToUser.mockReset()
    mocks.sendPushToUser.mockResolvedValue(undefined)
  })

  afterAll(async () => {
    await prisma.server.delete({ where: { id: serverId } })
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    await closeApp(app)
  })

  it('не отправляет socket/push участнику без rulesAccepted, но сохраняет льготные роли', async () => {
    const mentionedIds = [...allowedRecipientIds, pendingRecipientId]
    const content = mentionedIds.map((id) => `<@${id}>`).join(' ')
    const res = await app.inject({
      method: 'POST',
      url: `/discussions/${discussionId}/posts`,
      headers: authHeader(author),
      payload: { content }
    })
    expect(res.statusCode).toBe(200)

    const socketRecipients = mocks.emitToUser.mock.calls
      .filter(([, event]) => event === 'mention')
      .map(([userId]) => userId)
    const pushRecipients = mocks.sendPushToUser.mock.calls
      .filter(([, , category]) => category === 'mention')
      .map(([userId]) => userId)

    expect(new Set(socketRecipients)).toEqual(new Set(allowedRecipientIds))
    expect(new Set(pushRecipients)).toEqual(new Set(allowedRecipientIds))
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

describe('group DM message features', () => {
  let app: FastifyInstance
  let owner: TestUser
  let member: TestUser
  let outsider: TestUser
  let groupId: string
  let originalId: string
  let replyId: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    member = await registerUser(app)
    outsider = await registerUser(app)

    const group = await prisma.groupDm.create({
      data: {
        name: 'Test group',
        ownerId: owner.id,
        members: { create: [{ userId: owner.id }, { userId: member.id }] }
      }
    })
    groupId = group.id

    const original = await prisma.groupDmMessage.create({
      data: { groupId, senderId: owner.id, content: 'Original message' }
    })
    originalId = original.id
    const reply = await prisma.groupDmMessage.create({
      data: {
        groupId,
        senderId: member.id,
        content: 'Reply message',
        replyToId: original.id,
        editedAt: new Date()
      }
    })
    replyId = reply.id
    await prisma.groupDmMessageReaction.create({
      data: { messageId: reply.id, userId: member.id, emoji: '👍' }
    })
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('returns replies, edit markers and viewer-specific reactions to members', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/group-dms/${groupId}/messages`,
      headers: authHeader(member)
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as {
      messages: {
        id: string
        content: string
        editedAt: string | null
        replyTo: { id: string; content: string } | null
        reactions: { emoji: string; count: number; mine: boolean }[]
      }[]
    }
    const reply = body.messages.find((message) => message.id === replyId)
    expect(reply).toMatchObject({
      content: 'Reply message',
      replyTo: { id: originalId, content: 'Original message' },
      reactions: [{ emoji: '👍', count: 1, mine: true }]
    })
    expect(reply?.editedAt).toBeTruthy()
  })

  it('marks another member reaction as not mine', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/group-dms/${groupId}/messages`,
      headers: authHeader(owner)
    })
    const body = response.json() as { messages: { id: string; reactions: { mine: boolean }[] }[] }
    expect(body.messages.find((message) => message.id === replyId)?.reactions[0]?.mine).toBe(false)
  })

  it('does not expose group history to outsiders', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/group-dms/${groupId}/messages`,
      headers: authHeader(outsider)
    })
    expect(response.statusCode).toBe(403)
  })
})

describe('group DM membership', () => {
  let app: FastifyInstance
  let owner: TestUser
  let friend: TestUser
  let stranger: TestUser
  let groupId: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    friend = await registerUser(app)
    stranger = await registerUser(app)

    await prisma.friendship.create({
      data: { requesterId: owner.id, addresseeId: friend.id, status: 'accepted' }
    })

    const group = await prisma.groupDm.create({
      data: { name: 'Membership group', ownerId: owner.id, members: { create: [{ userId: owner.id }] } }
    })
    groupId = group.id
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('rejects adding someone who is not a friend of the owner', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/group-dms/${groupId}/members`,
      headers: authHeader(owner),
      payload: { memberIds: [stranger.id] }
    })
    expect(response.statusCode).toBe(403)
    const members = await prisma.groupDmMember.findMany({ where: { groupId } })
    expect(members.some((m) => m.userId === stranger.id)).toBe(false)
  })

  it('allows adding a friend of the owner', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/group-dms/${groupId}/members`,
      headers: authHeader(owner),
      payload: { memberIds: [friend.id] }
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as { group: { members: { id: string }[] } }
    expect(body.group.members.some((member) => member.id === friend.id)).toBe(true)
    const members = await prisma.groupDmMember.findMany({ where: { groupId } })
    expect(members.some((m) => m.userId === friend.id)).toBe(true)
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

type Ack<T> = { ok: true } & T | { ok: false; error: string }

describe('Group DM WebSocket ACL', () => {
  let app: FastifyInstance
  let url: string
  let owner: TestUser
  let viewer: TestUser
  let blocked: TestUser
  let groupId: string
  let oldMessageId: string
  let visibleMessageId: string
  let hiddenMessageId: string
  let deletedMessageId: string
  let hiddenQuoteMessageId: string
  const open: Socket[] = []

  const connect = (user: TestUser): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, {
        auth: { token: user.token },
        transports: ['websocket'],
        reconnection: false,
        timeout: 5000
      })
      open.push(socket)
      socket.on('connect', () => resolve(socket))
      socket.on('connect_error', reject)
    })

  const emitAck = <T>(socket: Socket, event: string, payload: Record<string, unknown>): Promise<Ack<T>> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit(event, payload, (result: Ack<T>) => {
        clearTimeout(timer)
        resolve(result)
      })
    })

  const waitEvent = <T>(socket: Socket, event: string, ms = 700): Promise<T | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      socket.once(event, (payload: T) => {
        clearTimeout(timer)
        resolve(payload)
      })
    })

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    owner = await registerUser(app)
    viewer = await registerUser(app)
    blocked = await registerUser(app)

    const originalMembershipAt = new Date(Date.now() - 20_000)
    const group = await prisma.groupDm.create({
      data: {
        name: 'ACL group',
        ownerId: owner.id,
        members: {
          create: [
            { userId: owner.id, joinedAt: originalMembershipAt },
            { userId: blocked.id, joinedAt: originalMembershipAt }
          ]
        }
      }
    })
    groupId = group.id
    oldMessageId = (await prisma.groupDmMessage.create({
      data: {
        groupId,
        senderId: owner.id,
        content: 'old before viewer joined',
        createdAt: new Date(Date.now() - 15_000)
      }
    })).id
    await prisma.groupDmMember.create({
      data: { groupId, userId: viewer.id, joinedAt: new Date(Date.now() - 10_000) }
    })
    visibleMessageId = (await prisma.groupDmMessage.create({
      data: {
        groupId,
        senderId: owner.id,
        content: 'visible to viewer',
        createdAt: new Date(Date.now() - 5_000)
      }
    })).id
    hiddenMessageId = (await prisma.groupDmMessage.create({
      data: {
        groupId,
        senderId: blocked.id,
        content: 'hidden by block',
        createdAt: new Date(Date.now() - 4_000)
      }
    })).id
    hiddenQuoteMessageId = (await prisma.groupDmMessage.create({
      data: {
        groupId,
        senderId: owner.id,
        content: 'visible message with hidden quote',
        replyToId: hiddenMessageId,
        createdAt: new Date(Date.now() - 3_000)
      }
    })).id
    deletedMessageId = (await prisma.groupDmMessage.create({
      data: {
        groupId,
        senderId: owner.id,
        content: '',
        deletedAt: new Date(),
        createdAt: new Date(Date.now() - 2_000)
      }
    })).id
    await prisma.block.create({ data: { blockerId: viewer.id, blockedId: blocked.id } })
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await prisma.groupDm.deleteMany({ where: { id: groupId } })
    await prisma.block.deleteMany({ where: { OR: [{ blockerId: viewer.id }, { blockedId: viewer.id }] } })
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, viewer.id, blocked.id] } } })
    await closeApp(app)
  })

  it('pin ack и broadcast требуют членство, joinedAt и отсутствие блока', async () => {
    const viewerSocket = await connect(viewer)
    const ownerSocket = await connect(owner)

    expect(await emitAck<{ message: { id: string } }>(viewerSocket, 'group_dm_pin_toggle', {
      messageId: hiddenMessageId
    })).toMatchObject({ ok: false })
    expect(await emitAck<{ message: { id: string } }>(viewerSocket, 'group_dm_pin_toggle', {
      messageId: oldMessageId
    })).toMatchObject({ ok: false })
    expect(await emitAck<{ message: { id: string; content: string } }>(viewerSocket, 'group_dm_pin_toggle', {
      messageId: visibleMessageId
    })).toMatchObject({ ok: true, message: { id: visibleMessageId, content: 'visible to viewer' } })

    const lateUpdate = waitEvent(viewerSocket, 'group_dm_message_updated')
    expect(await emitAck(ownerSocket, 'group_dm_pin_toggle', { messageId: oldMessageId })).toMatchObject({ ok: true })
    expect(await lateUpdate).toBeNull()

    viewerSocket.close()
    ownerSocket.close()
  })

  it('send отклоняет reply на скрытое, старое или удалённое сообщение', async () => {
    const socket = await connect(viewer)
    const before = await prisma.groupDmMessage.count({ where: { groupId } })
    for (const replyToId of [hiddenMessageId, oldMessageId, deletedMessageId]) {
      expect(await emitAck(socket, 'group_dm_send', {
        groupId,
        content: 'must not be created',
        replyToId
      })).toMatchObject({ ok: false })
    }
    expect(await prisma.groupDmMessage.count({ where: { groupId } })).toBe(before)

    const visibleReply = await emitAck<{ message: { replyTo: { id: string; content: string } } }>(socket, 'group_dm_send', {
      groupId,
      content: 'visible reply',
      replyToId: visibleMessageId
    })
    expect(visibleReply).toMatchObject({
      ok: true,
      message: { replyTo: { id: visibleMessageId, content: 'visible to viewer' } }
    })
    socket.close()
  })

  it('reaction ack и broadcast не возвращают реакции заблокированного', async () => {
    const blockedSocket = await connect(blocked)
    const viewerSocket = await connect(viewer)
    expect(await emitAck(blockedSocket, 'group_dm_reaction_toggle', {
      messageId: visibleMessageId,
      emoji: '👍'
    })).toMatchObject({ ok: true })
    expect(await emitAck(viewerSocket, 'group_dm_reaction_toggle', {
      messageId: hiddenMessageId,
      emoji: '👍'
    })).toMatchObject({ ok: false })

    const update = waitEvent<{ reactions: { count: number; reactors: { id: string }[] }[] }>(
      viewerSocket,
      'group_dm_reactions_updated'
    )
    const ack = await emitAck<{ reactions: { count: number; mine: boolean; reactors: { id: string }[] }[] }>(
      viewerSocket,
      'group_dm_reaction_toggle',
      { messageId: visibleMessageId, emoji: '👍' }
    )
    expect(ack).toMatchObject({ ok: true, reactions: [{ count: 1, mine: true }] })
    if (ack.ok) expect(ack.reactions[0].reactors.map((reactor) => reactor.id)).toEqual([viewer.id])
    expect(await update).toMatchObject({ reactions: [{ count: 1, reactors: [{ id: viewer.id }] }] })

    blockedSocket.close()
    viewerSocket.close()
  })

  it('блок бывшего участника продолжает скрывать его сообщение и реакции', async () => {
    await prisma.groupDmMember.delete({
      where: { groupId_userId: { groupId, userId: blocked.id } }
    })
    const socket = await connect(viewer)
    expect(await emitAck(socket, 'group_dm_pin_toggle', { messageId: hiddenMessageId })).toMatchObject({ ok: false })
    const ack = await emitAck<{ reactions: { reactors: { id: string }[] }[] }>(
      socket,
      'group_dm_reaction_toggle',
      { messageId: visibleMessageId, emoji: '❤️' }
    )
    expect(ack.ok).toBe(true)
    if (ack.ok) {
      expect(ack.reactions.flatMap((reaction) => reaction.reactors.map((reactor) => reactor.id))).not.toContain(blocked.id)
    }
    socket.close()
  })

  it('REST история применяет тот же ACL к сообщениям, цитатам и реакциям', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/group-dms/${groupId}/messages`,
      headers: authHeader(viewer)
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as {
      messages: {
        id: string
        content: string
        replyTo: { id: string } | null
        replyToId: string | null
        reactions: { reactors: { id: string }[] }[]
      }[]
    }
    const ids = body.messages.map((message) => message.id)
    expect(ids).toContain(visibleMessageId)
    expect(ids).toContain(hiddenQuoteMessageId)
    expect(ids).toContain(deletedMessageId)
    expect(ids).not.toContain(oldMessageId)
    expect(ids).not.toContain(hiddenMessageId)
    expect(body.messages.find((message) => message.id === deletedMessageId)?.content).toBe('')
    expect(body.messages.find((message) => message.id === hiddenQuoteMessageId)).toMatchObject({
      replyTo: null,
      replyToId: null
    })
    const visible = body.messages.find((message) => message.id === visibleMessageId)
    expect(visible?.reactions.flatMap((reaction) => reaction.reactors.map((reactor) => reactor.id))).toEqual([
      viewer.id,
      viewer.id
    ])
  })

  it('владелец может редактировать и удалять своё сообщение; late participant не получает tombstone', async () => {
    const ownerSocket = await connect(owner)
    const viewerSocket = await connect(viewer)

    const hiddenEdit = waitEvent(viewerSocket, 'group_dm_message_updated')
    expect(await emitAck(ownerSocket, 'group_dm_edit', {
      messageId: oldMessageId,
      content: 'edited by owner'
    })).toMatchObject({ ok: true })
    expect(await hiddenEdit).toBeNull()

    const hiddenPin = waitEvent(viewerSocket, 'group_dm_message_updated')
    expect(await emitAck(ownerSocket, 'group_dm_pin_toggle', { messageId: oldMessageId })).toMatchObject({ ok: true })
    expect(await hiddenPin).toBeNull()

    const hiddenDelete = waitEvent(viewerSocket, 'group_dm_message_updated')
    expect(await emitAck<{ message: { content: string; deletedAt: string } }>(ownerSocket, 'group_dm_delete', {
      messageId: oldMessageId
    })).toMatchObject({ ok: true, message: { content: '' } })
    expect(await hiddenDelete).toBeNull()
    // Идемпотентный повтор не ломает законную операцию владельца.
    expect(await emitAck(ownerSocket, 'group_dm_delete', { messageId: oldMessageId })).toMatchObject({ ok: true })

    const visibleDelete = waitEvent<{ id: string; content: string }>(viewerSocket, 'group_dm_message_updated')
    expect(await emitAck<{ message: { content: string } }>(ownerSocket, 'group_dm_delete', {
      messageId: visibleMessageId
    })).toMatchObject({ ok: true, message: { content: '' } })
    expect(await visibleDelete).toMatchObject({ id: visibleMessageId, content: '' })

    ownerSocket.close()
    viewerSocket.close()
  })
})

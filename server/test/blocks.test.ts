import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Блокировка обязана закрывать ВСЕ дорожки, а не только заявку в друзья.
// Личку и звонок она закрывает уже тем, что стирает дружбу, — здесь проверяется,
// что и без этого побочного эффекта (дружба и блок сосуществуют в БД) доступа нет,
// а также места, где заблокированные остаются рядом: групповая личка и форум.

describe('блокировка закрывает общение', () => {
  let app: FastifyInstance
  let url: string
  let blocker: TestUser
  let blocked: TestUser
  let third: TestUser
  let groupId: string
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

  // Отсутствие события — тоже результат, поэтому ждём ограниченное время.
  const waitEvent = <T>(socket: Socket, event: string, ms: number): Promise<T | null> =>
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

    blocker = await registerUser(app)
    blocked = await registerUser(app)
    third = await registerUser(app)

    // Дружба И блокировка одновременно: обычным путём так не выйдет (блок стирает
    // дружбу), но именно этот случай проверяет саму проверку блока, а не её замену
    // побочным эффектом.
    await prisma.friendship.create({
      data: { requesterId: blocker.id, addresseeId: blocked.id, status: 'accepted' }
    })
    await prisma.block.create({ data: { blockerId: blocker.id, blockedId: blocked.id } })

    const group = await prisma.groupDm.create({
      data: {
        name: 'Общая группа',
        ownerId: third.id,
        members: { create: [{ userId: third.id }, { userId: blocker.id }, { userId: blocked.id }] }
      }
    })
    groupId = group.id
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('не пропускает личное сообщение, даже когда дружба ещё числится', async () => {
    const sender = await connect(blocked)
    const ack = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      sender.emit('dm_send', { recipientId: blocker.id, content: 'привет' }, resolve)
    })
    expect(ack.ok).toBe(false)
    sender.close()
  })

  it('не доставляет «печатает…» в личке', async () => {
    const sender = await connect(blocked)
    const receiver = await connect(blocker)
    const leaked = waitEvent(receiver, 'dm_typing', 800)
    sender.emit('dm_typing', { toUserId: blocker.id })
    expect(await leaked).toBeNull()
    sender.close()
    receiver.close()
  })

  it('не даёт позвонить', async () => {
    const caller = await connect(blocked)
    const callee = await connect(blocker)
    const ring = waitEvent(callee, 'incoming_call', 1000)
    caller.emit('call_invite', { toUserId: blocker.id })
    expect(await ring).toBeNull()
    caller.close()
    callee.close()
  })

  it('в общей группе прячет сообщение от заблокировавшего, но не от остальных', async () => {
    const sender = await connect(blocked)
    const hiddenFrom = await connect(blocker)
    const outsider = await connect(third)

    const leaked = waitEvent<{ content: string }>(hiddenFrom, 'group_dm_message', 1500)
    const delivered = waitEvent<{ content: string }>(outsider, 'group_dm_message', 1500)
    sender.emit('group_dm_send', { groupId, content: 'слышно?' })

    expect(await delivered).toMatchObject({ content: 'слышно?' })
    expect(await leaked).toBeNull()

    sender.close()
    hiddenFrom.close()
    outsider.close()
  })

  it('не отдаёт сообщения заблокированного в истории группы', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: `/group-dms/${groupId}/messages`,
      headers: authHeader(blocker)
    })
    expect(mine.statusCode).toBe(200)
    const hidden = mine.json() as { messages: { senderId: string }[] }
    expect(hidden.messages.some((m) => m.senderId === blocked.id)).toBe(false)

    const theirs = await app.inject({
      method: 'GET',
      url: `/group-dms/${groupId}/messages`,
      headers: authHeader(third)
    })
    const visible = theirs.json() as { messages: { senderId: string }[] }
    expect(visible.messages.some((m) => m.senderId === blocked.id)).toBe(true)
  })

  it('не даёт собрать группу из тех, кто в блокировке', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/group-dms',
      headers: authHeader(third),
      payload: { name: 'Новая группа', memberIds: [blocker.id, blocked.id] }
    })
    expect(res.statusCode).toBe(403)
  })

  it('прячет посты заблокированного, но сохраняет чужие ответы на них', async () => {
    const server = await prisma.server.create({ data: { name: 'Сообщество', ownerId: third.id } })
    await prisma.membership.createMany({
      data: [
        { userId: third.id, serverId: server.id, role: 'admin' },
        { userId: blocker.id, serverId: server.id },
        { userId: blocked.id, serverId: server.id }
      ]
    })
    const discussion = await prisma.discussion.create({
      data: { serverId: server.id, title: 'Тема', authorId: third.id }
    })
    const root = await prisma.post.create({
      data: { discussionId: discussion.id, authorId: third.id, content: 'корень' }
    })
    const fromBlocked = await prisma.post.create({
      data: { discussionId: discussion.id, parentId: root.id, authorId: blocked.id, content: 'скрытое' }
    })
    const reply = await prisma.post.create({
      data: { discussionId: discussion.id, parentId: fromBlocked.id, authorId: third.id, content: 'ответ' }
    })

    const res = await app.inject({
      method: 'GET',
      url: `/discussions/${discussion.id}`,
      headers: authHeader(blocker)
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { discussion: { posts: { id: string; parentId: string | null }[] } }
    const ids = body.discussion.posts.map((p) => p.id)
    expect(ids).not.toContain(fromBlocked.id)
    // Ответ третьего не пропадает вместе со скрытым постом, а перецепляется к корню:
    // иначе блокировка утаскивала бы за собой чужие сообщения.
    expect(ids).toContain(reply.id)
    expect(body.discussion.posts.find((p) => p.id === reply.id)?.parentId).toBe(root.id)
  })
})

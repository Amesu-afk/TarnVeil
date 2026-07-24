import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// «Печатает…» в групповой личке: событие эфемерное, поэтому проверяем не БД,
// а кому именно оно доехало — участнику да, постороннему нет.

describe('индикатор набора в групповой личке', () => {
  let app: FastifyInstance
  let url: string
  let owner: TestUser
  let member: TestUser
  let outsider: TestUser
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

  // Ждём событие ограниченное время: отсутствие события — тоже осмысленный результат.
  const waitTyping = (socket: Socket, ms: number): Promise<{ groupId: string; userId: string } | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      socket.once('group_dm_typing', (payload: { groupId: string; userId: string }) => {
        clearTimeout(timer)
        resolve(payload)
      })
    })

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    owner = await registerUser(app)
    member = await registerUser(app)
    outsider = await registerUser(app)

    const group = await prisma.groupDm.create({
      data: {
        name: 'Печатающая группа',
        ownerId: owner.id,
        members: { create: [{ userId: owner.id }, { userId: member.id }] }
      }
    })
    groupId = group.id
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('доставляет событие другим участникам группы', async () => {
    const ownerSocket = await connect(owner)
    const memberSocket = await connect(member)

    const received = waitTyping(memberSocket, 3000)
    ownerSocket.emit('group_dm_typing', { groupId })

    expect(await received).toMatchObject({ groupId, userId: owner.id })

    ownerSocket.close()
    memberSocket.close()
  })

  it('не шлёт событие обратно самому печатающему', async () => {
    const ownerSocket = await connect(owner)

    const echo = waitTyping(ownerSocket, 800)
    ownerSocket.emit('group_dm_typing', { groupId })

    expect(await echo).toBeNull()

    ownerSocket.close()
  })

  // Иначе, зная id группы, посторонний мог бы дёргать участников уведомлением.
  it('игнорирует событие от того, кто не состоит в группе', async () => {
    const outsiderSocket = await connect(outsider)
    const memberSocket = await connect(member)

    const leaked = waitTyping(memberSocket, 800)
    outsiderSocket.emit('group_dm_typing', { groupId })

    expect(await leaked).toBeNull()

    outsiderSocket.close()
    memberSocket.close()
  })
})

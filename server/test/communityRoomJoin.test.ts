import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Сокет входит в комнату `server:<id>` по своим членствам при подключении. Вступивший
// в сообщество (или создавший его) уже после подключения раньше в комнату не попадал
// и до переподключения не получал ничего из emitToServer.

describe('живые события сообщества сразу после вступления', () => {
  let app: FastifyInstance
  let url: string
  let owner: TestUser
  let member: TestUser
  const open: Socket[] = []

  const connect = (user: TestUser): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false })
      open.push(socket)
      socket.on('connect', () => resolve(socket))
      socket.on('connect_error', reject)
    })

  const nextEvent = (socket: Socket, event: string): Promise<{ serverId: string; title: string }> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`не пришло событие ${event}`)), 3000)
      socket.once(event, (payload) => {
        clearTimeout(timer)
        resolve(payload)
      })
    })

  const createDiscussion = async (serverId: string, title: string) => {
    const res = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/discussions`,
      headers: authHeader(owner),
      payload: { title }
    })
    expect(res.statusCode).toBe(200)
  }

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    owner = await registerUser(app)
    member = await registerUser(app)
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('создатель получает события своего нового сообщества без переподключения', async () => {
    const ownerSocket = await connect(owner)
    const created = await app.inject({ method: 'POST', url: '/servers', headers: authHeader(owner), payload: { name: 'Комната создателя' } })
    const serverId = (created.json() as { server: { id: string } }).server.id

    const activity = nextEvent(ownerSocket, 'discussion_activity')
    await createDiscussion(serverId, 'Первая тема')
    expect(await activity).toMatchObject({ serverId, title: 'Первая тема' })
  })

  it('вступивший по приглашению получает события без переподключения', async () => {
    const created = await app.inject({ method: 'POST', url: '/servers', headers: authHeader(owner), payload: { name: 'Комната по приглашению' } })
    const serverId = (created.json() as { server: { id: string } }).server.id
    const invite = await app.inject({ method: 'POST', url: `/servers/${serverId}/invites`, headers: authHeader(owner), payload: {} })
    const { code } = invite.json() as { code: string }

    // Сокет открыт ДО вступления — как у человека, который просто пользуется приложением.
    const memberSocket = await connect(member)
    const joined = await app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(member) })
    expect(joined.statusCode).toBe(200)

    const activity = nextEvent(memberSocket, 'discussion_activity')
    await createDiscussion(serverId, 'Тема для новичка')
    expect(await activity).toMatchObject({ serverId, title: 'Тема для новичка' })
  })

  it('открытый join скрывает приватные каналы у нового и существующего участника', async () => {
    const created = await app.inject({
      method: 'POST', url: '/servers', headers: authHeader(owner),
      payload: { name: 'Открытое сообщество с приватным каналом' },
    })
    const serverId = (created.json() as { server: { id: string } }).server.id
    const opened = await app.inject({
      method: 'PATCH', url: `/servers/${serverId}`, headers: authHeader(owner),
      payload: { isDiscoverable: true },
    })
    expect(opened.statusCode).toBe(200)
    const publicChannel = await prisma.channel.create({
      data: { name: 'Публичный', type: 'text', isPrivate: false, serverId },
    })
    await prisma.channel.create({
      data: { name: 'Приватный', type: 'text', isPrivate: true, serverId },
    })

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const joined = await app.inject({
        method: 'POST', url: `/servers/${serverId}/join`, headers: authHeader(member),
      })
      expect(joined.statusCode).toBe(200)
      const channels = (joined.json() as { server: { channels: Array<{ id: string }> } }).server.channels
      expect(channels.map((channel) => channel.id)).toEqual([publicChannel.id])
    }
  })
})

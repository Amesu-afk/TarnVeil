import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Вторая половина медиа-доступа рядом со звонками: голосовой канал сообщества.
// Токен на него выдаётся только тому, кто реально встал в комнату по сокету, —
// одного членства в сообществе недостаточно.

type Ack = { ok: true } | { ok: false; error: string }

const previous: Record<string, string | undefined> = {}
function setEnv(name: string, value: string) {
  previous[name] = process.env[name]
  process.env[name] = value
}

describe('доступ к голосовой комнате сообщества', () => {
  let app: FastifyInstance
  let url: string
  let member: TestUser
  let outsider: TestUser
  let voiceChannelId: string
  let textChannelId: string
  const open: Socket[] = []

  const connect = (user: TestUser): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, {
        auth: { token: user.token },
        transports: ['websocket'],
        reconnection: false,
        timeout: 5000,
      })
      open.push(socket)
      socket.on('connect', () => resolve(socket))
      socket.on('connect_error', reject)
    })

  const voiceJoin = (socket: Socket, channelId: string): Promise<Ack> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit('voice_join', channelId, (result: Ack) => {
        clearTimeout(timer)
        resolve(result)
      })
    })

  const mediaSession = (user: TestUser, room: string) =>
    app.inject({ method: 'GET', url: `/media/session?room=${encodeURIComponent(room)}`, headers: authHeader(user) })

  beforeAll(async () => {
    setEnv('TARNMEDIA_CONTROL_SECRET', 'test-control-secret-not-for-production-use-32+')
    setEnv('TARNMEDIA_JWT_SECRET', 'test-tarnmedia-jwt-secret-long-enough-for-hs256')
    setEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')

    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    member = await registerUser(app)
    outsider = await registerUser(app)

    const server = await prisma.server.create({ data: { name: `voice_${Date.now()}`, ownerId: member.id } })
    await prisma.membership.create({ data: { userId: member.id, serverId: server.id, role: 'member' } })
    const voice = await prisma.channel.create({ data: { name: 'Голосовая', type: 'voice', serverId: server.id } })
    const text = await prisma.channel.create({ data: { name: 'Текстовая', type: 'text', serverId: server.id } })
    voiceChannelId = voice.id
    textChannelId = text.id
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await closeApp(app)
  })

  // Ключевое правило: членства мало, нужно именно присутствие в комнате.
  it('участник сообщества без входа в комнату токен не получает', async () => {
    expect((await mediaSession(member, voiceChannelId)).statusCode).toBe(403)
  })

  it('после входа в комнату токен выдаётся, после выхода — нет', async () => {
    const socket = await connect(member)

    expect(await voiceJoin(socket, voiceChannelId)).toMatchObject({ ok: true })
    const granted = await mediaSession(member, voiceChannelId)
    expect(granted.statusCode).toBe(200)
    expect(granted.json()).toMatchObject({ backend: 'tarnmedia' })

    socket.emit('voice_leave')
    // Присутствие снимается обработчиком выхода — ждём, пока сервер его обработает.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect((await mediaSession(member, voiceChannelId)).statusCode).toBe(403)

    socket.close()
  })

  it('обрыв соединения тоже освобождает комнату', async () => {
    const socket = await connect(member)
    expect(await voiceJoin(socket, voiceChannelId)).toMatchObject({ ok: true })
    expect((await mediaSession(member, voiceChannelId)).statusCode).toBe(200)

    socket.close()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect((await mediaSession(member, voiceChannelId)).statusCode).toBe(403)
  })

  it('посторонний не встаёт в комнату чужого сообщества', async () => {
    const socket = await connect(outsider)
    expect(await voiceJoin(socket, voiceChannelId)).toMatchObject({ ok: false })
    expect((await mediaSession(outsider, voiceChannelId)).statusCode).toBe(403)
    socket.close()
  })

  it('в текстовый канал встать нельзя', async () => {
    const socket = await connect(member)
    expect(await voiceJoin(socket, textChannelId)).toMatchObject({ ok: false })
    expect((await mediaSession(member, textChannelId)).statusCode).toBe(400)
    socket.close()
  })

  it('несуществующая комната отклоняется', async () => {
    const socket = await connect(member)
    expect(await voiceJoin(socket, 'нет-такого-канала')).toMatchObject({ ok: false })
    socket.close()
  })
})

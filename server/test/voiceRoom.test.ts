import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, promoteToGlobalAdmin, registerUser, type TestUser } from './helpers'

// Вторая половина медиа-доступа рядом со звонками: голосовой канал сообщества.
// Токен на него выдаётся только тому, кто реально встал в комнату по сокету, —
// одного членства в сообществе недостаточно.

type Ack = { ok: true } | { ok: false; error: string }
type VoiceStatePayload = Record<string, Array<{ socketId: string; userId: string; username: string; displayName: string }>>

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
  let moderator: TestUser
  let admin: TestUser
  let globalAdmin: TestUser
  let serverId: string
  let voiceChannelId: string
  let privateVoiceChannelId: string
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

  const nextEvent = <T>(socket: Socket, event: string): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(event, onEvent)
        reject(new Error(`не пришло событие ${event}`))
      }, 4000)
      const onEvent = (payload: T) => {
        clearTimeout(timer)
        resolve(payload)
      }
      socket.once(event, onEvent)
    })

  // Слушатель ставится до рукопожатия: начальный voice_state приходит сразу после
  // connect и иначе легко потерять его в гонке с Promise resolve.
  const connectWithVoiceState = (user: TestUser): Promise<{ socket: Socket; state: VoiceStatePayload }> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, {
        auth: { token: user.token },
        transports: ['websocket'],
        reconnection: false,
        timeout: 5000,
      })
      open.push(socket)
      const timer = setTimeout(() => reject(new Error('не пришёл начальный voice_state')), 5000)
      socket.once('voice_state', (state: VoiceStatePayload) => {
        clearTimeout(timer)
        resolve({ socket, state })
      })
      socket.on('connect_error', reject)
    })

  const leaveAndClose = async (socket: Socket) => {
    socket.emit('voice_leave')
    await new Promise((resolve) => setTimeout(resolve, 100))
    socket.close()
  }

  beforeAll(async () => {
    setEnv('TARNMEDIA_CONTROL_SECRET', 'test-control-secret-not-for-production-use-32+')
    setEnv('TARNMEDIA_JWT_SECRET', 'test-tarnmedia-jwt-secret-long-enough-for-hs256')
    setEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')

    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    member = await registerUser(app)
    outsider = await registerUser(app)
    moderator = await registerUser(app)
    admin = await registerUser(app)
    globalAdmin = await registerUser(app)
    await promoteToGlobalAdmin(globalAdmin)

    const server = await prisma.server.create({ data: { name: `voice_${Date.now()}`, ownerId: member.id } })
    serverId = server.id
    await prisma.membership.create({ data: { userId: member.id, serverId: server.id, role: 'member' } })
    await prisma.membership.create({ data: { userId: moderator.id, serverId: server.id, role: 'moderator' } })
    await prisma.membership.create({ data: { userId: admin.id, serverId: server.id, role: 'member' } })
    const voice = await prisma.channel.create({ data: { name: 'Голосовая', type: 'voice', serverId: server.id } })
    const privateVoice = await prisma.channel.create({
      data: { name: 'Приватная голосовая', type: 'voice', isPrivate: true, serverId: server.id },
    })
    const text = await prisma.channel.create({ data: { name: 'Текстовая', type: 'text', serverId: server.id } })
    voiceChannelId = voice.id
    privateVoiceChannelId = privateVoice.id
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

  it('обычный участник не входит в приватный voice по известному ID', async () => {
    // admin-фикстура до повышения состоит в сервере с ролью member.
    const socket = await connect(admin)
    expect(await voiceJoin(socket, privateVoiceChannelId)).toMatchObject({ ok: false })
    expect((await mediaSession(admin, privateVoiceChannelId)).statusCode).toBe(403)
    socket.close()
  })

  it('voice_state скрывает private от участника, но показывает модератору', async () => {
    const ordinary = await connectWithVoiceState(admin)
    const mod = await connectWithVoiceState(moderator)
    const ordinaryBroadcast = nextEvent<VoiceStatePayload>(ordinary.socket, 'voice_state')
    const moderatorBroadcast = nextEvent<VoiceStatePayload>(mod.socket, 'voice_state')

    expect(await voiceJoin(mod.socket, privateVoiceChannelId)).toMatchObject({ ok: true })
    const [ordinaryState, moderatorState] = await Promise.all([ordinaryBroadcast, moderatorBroadcast])
    expect(ordinaryState).not.toHaveProperty(privateVoiceChannelId)
    expect(moderatorState[privateVoiceChannelId]).toEqual([
      expect.objectContaining({ userId: moderator.id }),
    ])

    // Отдельно проверяем начальный snapshot нового сокета (sendVoiceStateToSocket).
    const late = await connectWithVoiceState(admin)
    expect(late.state).not.toHaveProperty(privateVoiceChannelId)

    await leaveAndClose(mod.socket)
    ordinary.socket.close()
    late.socket.close()
  })

  it.each(['owner', 'moderator', 'admin', 'globalAdmin'] as const)(
    'private voice и media session разрешены роли %s',
    async (kind) => {
      const user = { owner: member, moderator, admin, globalAdmin }[kind]
      if (kind === 'admin') {
        const promoted = await app.inject({
          method: 'POST',
          url: `/servers/${serverId}/members/${admin.id}/role`,
          headers: authHeader(member),
          payload: { role: 'admin' },
        })
        expect(promoted.statusCode).toBe(200)
      }
      if (kind === 'globalAdmin') {
        expect(await prisma.membership.count({ where: { userId: user.id, serverId } })).toBe(0)
      }

      const socket = await connect(user)
      expect(await voiceJoin(socket, privateVoiceChannelId)).toMatchObject({ ok: true })
      expect((await mediaSession(user, privateVoiceChannelId)).statusCode).toBe(200)
      await leaveAndClose(socket)
    }
  )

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
    expect(await voiceJoin(socket, privateVoiceChannelId)).toMatchObject({ ok: false })
    expect((await mediaSession(outsider, voiceChannelId)).statusCode).toBe(403)
    expect((await mediaSession(outsider, privateVoiceChannelId)).statusCode).toBe(403)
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

  it('понижение роли выселяет из private voice и отзывает media session', async () => {
    const { socket } = await connectWithVoiceState(moderator)
    const joinedState = nextEvent<VoiceStatePayload>(socket, 'voice_state')
    expect(await voiceJoin(socket, privateVoiceChannelId)).toMatchObject({ ok: true })
    expect(await joinedState).toHaveProperty(privateVoiceChannelId)

    const forcedLeave = nextEvent<{ channelId: string; reason: string }>(socket, 'voice_force_leave')
    const updatedState = nextEvent<VoiceStatePayload>(socket, 'voice_state')
    const downgraded = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${moderator.id}/role`,
      headers: authHeader(member),
      payload: { role: 'member' },
    })
    expect(downgraded.statusCode).toBe(200)
    expect(await forcedLeave).toMatchObject({ channelId: privateVoiceChannelId, reason: 'role_changed' })
    expect(await updatedState).not.toHaveProperty(privateVoiceChannelId)
    expect((await mediaSession(moderator, privateVoiceChannelId)).statusCode).toBe(403)

    const restored = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${moderator.id}/role`,
      headers: authHeader(member),
      payload: { role: 'moderator' },
    })
    expect(restored.statusCode).toBe(200)
    socket.close()
  })

  it('kick выселяет из private voice и обновляет voice_state', async () => {
    const { socket } = await connectWithVoiceState(moderator)
    const joinedState = nextEvent<VoiceStatePayload>(socket, 'voice_state')
    expect(await voiceJoin(socket, privateVoiceChannelId)).toMatchObject({ ok: true })
    expect(await joinedState).toHaveProperty(privateVoiceChannelId)

    const forcedLeave = nextEvent<{ channelId: string; reason: string }>(socket, 'voice_force_leave')
    const updatedState = nextEvent<VoiceStatePayload>(socket, 'voice_state')
    const kicked = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${moderator.id}/kick`,
      headers: authHeader(member),
      payload: { reason: 'тест' },
    })
    expect(kicked.statusCode).toBe(200)
    expect(await forcedLeave).toMatchObject({ channelId: privateVoiceChannelId, reason: 'kicked' })
    expect(await updatedState).not.toHaveProperty(privateVoiceChannelId)
    expect((await mediaSession(moderator, privateVoiceChannelId)).statusCode).toBe(403)
    socket.close()
  })
})

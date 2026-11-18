import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Пространственная комната переживает транспортный обрыв так же, как голосовая:
// запись участника и позиция переезжают на новый сокет, а не выбрасываются сразу.
// Раньше любой disconnect снимал человека с spatial_* и выселял из SFU.

type Ack = { ok: true } | { ok: false; error: string }

const previous: Record<string, string | undefined> = {}
function setEnv(name: string, value: string) {
  previous[name] = process.env[name]
  process.env[name] = value
}

describe('пространственная комната и обрыв транспорта', () => {
  let app: FastifyInstance
  let url: string
  let owner: TestUser
  let owner2: TestUser
  let observer: TestUser
  let serverId: string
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

  const spatialJoin = (socket: Socket, room: string): Promise<Ack> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit('spatial_join', { room, x: 0.25, y: 0.75 }, (result: Ack) => {
        clearTimeout(timer)
        resolve(result)
      })
    })

  const waitFor = (socket: Socket, event: string, ms = 3000): Promise<unknown | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      socket.once(event, (payload: unknown) => {
        clearTimeout(timer)
        resolve(payload ?? {})
      })
    })

  const mediaSession = (user: TestUser, room: string) =>
    app.inject({ method: 'GET', url: `/media/session?room=${encodeURIComponent(room)}`, headers: authHeader(user) })

  beforeAll(async () => {
    setEnv('TARNMEDIA_CONTROL_SECRET', 'test-control-secret-not-for-production-use-32+')
    setEnv('TARNMEDIA_JWT_SECRET', 'test-tarnmedia-jwt-secret-long-enough-for-hs256')
    setEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')
    // Не ждать 30 секунд в тесте; значение читается в момент disconnect.
    setEnv('SPATIAL_RECONNECT_GRACE_MS', '700')

    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    owner = await registerUser(app)
    owner2 = await registerUser(app)
    observer = await registerUser(app)

    const server = await prisma.server.create({ data: { name: `spatial_${Date.now()}`, ownerId: owner.id } })
    serverId = server.id
    for (const user of [owner, owner2, observer]) {
      await prisma.membership.create({ data: { userId: user.id, serverId, role: 'member' } })
    }
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await closeApp(app)
  })

  it('переносит участника на новый сокет без spatial_left', async () => {
    const room = `spatial:${serverId}`
    const ownerSocket = await connect(owner)
    const observerSocket = await connect(observer)

    expect(await spatialJoin(ownerSocket, room)).toEqual({ ok: true })
    expect(await spatialJoin(observerSocket, room)).toEqual({ ok: true })
    await waitFor(observerSocket, 'spatial_state')

    let left = 0
    observerSocket.on('spatial_left', () => { left++ })

    // Обрыв транспорта: сервер видит transport close, а клиент не переподключается.
    ownerSocket.io.engine.close()
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(left).toBe(0)
    // Присутствие ещё живо — /media/session продолжает выдавать токен.
    expect((await mediaSession(owner, room)).statusCode).toBe(200)

    const resumed = await connect(owner)
    const state = await waitFor(observerSocket, 'spatial_state')
    expect(Array.isArray((state as { peers?: unknown[] }).peers)).toBe(true)
    const peers = (state as { peers: Array<{ userId: string }> }).peers
    expect(peers.filter((peer) => peer.userId === owner.id)).toHaveLength(1)

    // Клиент после реконнекта повторяет spatial_join — он должен быть идемпотентен.
    expect(await spatialJoin(resumed, room)).toEqual({ ok: true })
    expect(left).toBe(0)
  })

  it('снимает участника после истечения окна', async () => {
    const room = `spatial:${serverId}`
    const ownerSocket = await connect(owner2)
    const observerSocket = await connect(observer)

    expect(await spatialJoin(ownerSocket, room)).toEqual({ ok: true })
    expect(await spatialJoin(observerSocket, room)).toEqual({ ok: true })
    await waitFor(observerSocket, 'spatial_state')

    const leftEvent = waitFor(observerSocket, 'spatial_left', 2000)
    ownerSocket.io.engine.close()
    expect(await leftEvent).toMatchObject({ userId: owner2.id })
    expect((await mediaSession(owner2, room)).statusCode).toBe(403)
  })
})

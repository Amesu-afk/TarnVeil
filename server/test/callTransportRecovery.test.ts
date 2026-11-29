import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { authHeader, closeApp, makeApp, prisma, type TestUser } from './helpers'

describe('восстановление звонка после обрыва транспорта', () => {
  let app: FastifyInstance
  let url: string
  const sockets: Socket[] = []
  const newUser = async (): Promise<TestUser> => {
    const username = `recover_${randomUUID().slice(0, 8)}`
    const row = await prisma.user.create({ data: { username, usernameLower: username, passwordHash: 'unused-test-password', notifyCall: false } })
    const session = await prisma.session.create({ data: { userId: row.id } })
    return { id: row.id, username, token: jwt.sign({ userId: row.id, username, sessionVersion: row.sessionVersion, sid: session.id }, process.env.JWT_SECRET!, { expiresIn: '1h' }) }
  }
  const connect = (user: TestUser): Promise<Socket> => new Promise((resolve, reject) => {
    const socket = ioClient(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false })
    sockets.push(socket)
    socket.once('connect', () => socket.timeout(5000).emit('call_list', null, (error: Error | null) => error ? reject(error) : resolve(socket)))
    socket.once('connect_error', reject)
  })
  const request = <T,>(socket: Socket, name: string, payload: unknown = null) => socket.timeout(4000).emitWithAck(name, payload) as Promise<T>
  const media = (user: TestUser, room: string) => app.inject({ method: 'GET', url: `/media/session?room=${encodeURIComponent(room)}`, headers: authHeader(user) })
  const pair = async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    return { a, b, caller: await connect(a), callee: await connect(b) }
  }
  const invite = async (caller: Socket, callee: Socket, toUserId: string) => new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('call invite timed out')), 4000)
    callee.once('incoming_call', (p: { room: string }) => { clearTimeout(timeout); resolve(p.room) })
    caller.emit('call_invite', { toUserId })
  })

  beforeAll(async () => {
    vi.stubEnv('TARNMEDIA_CONTROL_SECRET', 'call-transport-control-secret-long-enough')
    vi.stubEnv('TARNMEDIA_JWT_SECRET', 'call-transport-jwt-secret-long-enough')
    vi.stubEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')
    vi.spyOn(await import('../src/lib/mediaAdmin'), 'removeUserFromMediaRoom').mockResolvedValue(undefined)
    vi.spyOn(await import('../src/lib/mediaAdmin'), 'deleteMediaRoom').mockResolvedValue(undefined)
    app = await makeApp()
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(() => { for (const socket of sockets.splice(0)) socket.close() })
  afterAll(async () => { await closeApp(app); vi.restoreAllMocks(); vi.unstubAllEnvs() })

  it('keeps media grant through transport close and resumes same session without SFU removal', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    expect(await request(callee, 'call_accept', { toUserId: a.id, room })).toEqual({ ok: true })
    const remove = vi.mocked((await import('../src/lib/mediaAdmin')).removeUserFromMediaRoom)
    remove.mockClear()
    callee.io.engine.close()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect((await media(b, room)).statusCode).toBe(200)
    const resumed = await connect(b)
    expect((await media(b, room)).statusCode).toBe(200)
    expect(remove).not.toHaveBeenCalled()
    expect(await request<unknown[]>(resumed, 'call_list')).toContainEqual(expect.objectContaining({ room, participants: 2 }))
  })

  it('cleans up after the 15 second recovery grace expires', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    await request(callee, 'call_accept', { toUserId: a.id, room })
    callee.io.engine.close()
    await new Promise(resolve => setTimeout(resolve, 15_250))
    expect((await media(b, room)).statusCode).toBe(403)
    expect(await request<unknown[]>(caller, 'call_list')).toContainEqual(expect.objectContaining({ room, participants: 1 }))
  }, 20_000)

  it('cleans up immediately for an explicit namespace disconnect', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    await request(callee, 'call_accept', { toUserId: a.id, room })
    callee.disconnect()
    await new Promise(resolve => setTimeout(resolve, 100))
    expect((await media(b, room)).statusCode).toBe(403)
  })

  it('does not let another authenticated session inherit the disconnected socket', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    await request(callee, 'call_accept', { toUserId: a.id, room })
    callee.io.engine.close()
    await new Promise(resolve => setTimeout(resolve, 100))
    const otherSessionRow = await prisma.session.create({ data: { userId: b.id } })
    const otherSession = { ...b, token: jwt.sign({ userId: b.id, username: b.username, sessionVersion: 0, sid: otherSessionRow.id, iat: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET!, { expiresIn: '1h' }) }
    const other = await connect(otherSession)
    other.emit('call_end', { room })
    await new Promise(resolve => setTimeout(resolve, 100))
    // If the other token had inherited the old socket, its explicit leave would
    // revoke this participant's grant. The original session still owns the pending slot.
    expect((await media(b, room)).statusCode).toBe(200)
    expect(await request<unknown[]>(other, 'call_list')).toContainEqual(expect.objectContaining({ room, participants: 2 }))
  })

  it('does not restore a call closed during the grace period', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    await request(callee, 'call_accept', { toUserId: a.id, room })
    callee.io.engine.close()
    await new Promise(resolve => setTimeout(resolve, 100))
    caller.emit('call_end', { room })
    await new Promise(resolve => setTimeout(resolve, 100))
    const resumed = await connect(b)
    expect(await request<unknown[]>(resumed, 'call_list')).toEqual([])
    expect(await request(resumed, 'call_join', { room })).toMatchObject({ ok: false })
  })
})

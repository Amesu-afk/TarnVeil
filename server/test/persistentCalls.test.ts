import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { authHeader, closeApp, makeApp, prisma, type TestUser } from './helpers'

interface ListedCall { room: string; peerId?: string; groupId?: string; participants: number }
interface JoinResult { ok: boolean; room?: string; reason?: string }

describe('продолжающиеся личные и групповые звонки', () => {
  let app: FastifyInstance
  let url: string
  const sockets: Socket[] = []
  const newUser = async (): Promise<TestUser> => {
    const username = `persist_${randomUUID().slice(0, 8)}`
    const row = await prisma.user.create({ data: { username, usernameLower: username, passwordHash: 'unused-test-password', notifyCall: false } })
    const session = await prisma.session.create({ data: { userId: row.id } })
    return { id: row.id, username, token: jwt.sign({ userId: row.id, username, sessionVersion: row.sessionVersion, sid: session.id }, process.env.JWT_SECRET!, { expiresIn: '1h' }) }
  }

  const connect = (user: TestUser, modern = true): Promise<Socket> => new Promise((resolve, reject) => {
    const socket = ioClient(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false })
    sockets.push(socket)
    socket.once('connect', () => {
      if (!modern) return resolve(socket)
      socket.timeout(5000).emit('call_list', null, (error: Error | null) => error ? reject(error) : resolve(socket))
    })
    socket.once('connect_error', reject)
  })
  const event = (socket: Socket, name: string): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Missing ${name}`)), 3000)
    socket.once(name, payload => { clearTimeout(timer); resolve(payload ?? {}) })
  })
  const request = <T,>(socket: Socket, name: string, payload: unknown = null): Promise<T> => socket.timeout(3000).emitWithAck(name, payload)
  const media = (user: TestUser, room: string) => app.inject({ method: 'GET', url: `/media/session?room=${encodeURIComponent(room)}`, headers: authHeader(user) })
  const pair = async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    return { a, b, caller: await connect(a), callee: await connect(b) }
  }
  const invite = async (caller: Socket, callee: Socket, toUserId: string) => {
    const incoming = event(callee, 'incoming_call'), ringing = event(caller, 'call_ringing')
    caller.emit('call_invite', { toUserId })
    await incoming
    return (await ringing).room as string
  }

  beforeAll(async () => {
    vi.stubEnv('TARNMEDIA_CONTROL_SECRET', 'persistent-calls-control-secret-long-enough')
    vi.stubEnv('TARNMEDIA_JWT_SECRET', 'persistent-calls-jwt-secret-long-enough')
    vi.stubEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')
    vi.spyOn(await import('../src/lib/mediaAdmin'), 'removeUserFromMediaRoom').mockResolvedValue(undefined)
    vi.spyOn(await import('../src/lib/mediaAdmin'), 'deleteMediaRoom').mockResolvedValue(undefined)
    app = await makeApp()
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.close()
  })
  afterAll(async () => { await closeApp(app); vi.restoreAllMocks(); vi.unstubAllEnvs() })

  it('оставляет одного участника, даёт вернуться, закрывается после последнего выхода', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    expect(await request(callee, 'call_accept', { toUserId: a.id, room })).toEqual({ ok: true })
    const left = event(callee, 'call_participant_left')
    caller.emit('call_end', { room })
    expect(await left).toMatchObject({ userId: a.id, remaining: 1 })
    expect((await media(a, room)).statusCode).toBe(403)
    expect((await media(b, room)).statusCode).toBe(200)
    expect(await request<ListedCall[]>(caller, 'call_list')).toContainEqual({ room, peerId: b.id, participants: 1 })
    expect(await request<JoinResult>(caller, 'call_join', { room })).toMatchObject({ ok: true, room })
    expect((await media(a, room)).statusCode).toBe(200)
    const secondLeft = event(callee, 'call_participant_left')
    caller.emit('call_end', { room }); await secondLeft
    callee.emit('call_end', { room })
    expect(await request<ListedCall[]>(callee, 'call_list')).toEqual([])
    expect((await media(b, room)).statusCode).toBe(403)
    expect(await request<JoinResult>(caller, 'call_join', { room })).toMatchObject({ ok: false })
  })

  it('по окончании 45 секунд снимает рингтон, сохраняет звонок и разрешает поздний вход', async () => {
    const { a, b, caller, callee } = await pair()
    let expire: (() => void) | undefined
    const original = globalThis.setTimeout
    const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 45000) expire = () => callback(...args)
      return original(callback, delay, ...args)
    }) as typeof setTimeout)
    const room = await invite(caller, callee, b.id)
    timerSpy.mockRestore()
    expect(expire).toBeTypeOf('function')
    const canceled = event(callee, 'call_canceled'), waiting = event(caller, 'call_waiting')
    expire!()
    expect(await canceled).toMatchObject({ room })
    expect(await waiting).toMatchObject({ room, reason: 'timeout' })
    expect(await request(callee, 'call_sync')).toEqual({ incoming: null })
    expect((await media(a, room)).statusCode).toBe(200)
    expect((await media(b, room)).statusCode).toBe(403)
    expect(await request<ListedCall[]>(callee, 'call_list')).toContainEqual({ room, peerId: a.id, participants: 1 })
    expect(await request(callee, 'call_accept', { toUserId: a.id, room })).toEqual({ ok: false, reason: 'no_invite' })
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: true })
    expect((await media(b, room)).statusCode).toBe(200)
  })

  it('отклонение вызова сохраняет возможность позднее присоединиться', async () => {
    const { a, b, caller, callee } = await pair()
    const room = await invite(caller, callee, b.id)
    const waiting = event(caller, 'call_waiting')
    callee.emit('call_decline', { toUserId: a.id, room })
    expect(await waiting).toMatchObject({ reason: 'declined', room })
    expect((await media(a, room)).statusCode).toBe(200)
    expect((await media(b, room)).statusCode).toBe(403)
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: true })
  })

  it('вызываемый офлайн может открыть приложение и войти в ожидающий звонок', async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    const caller = await connect(a), waiting = event(caller, 'call_waiting'), ringing = event(caller, 'call_ringing')
    caller.emit('call_invite', { toUserId: b.id })
    const room = (await ringing).room as string
    expect(await waiting).toMatchObject({ room, reason: 'offline' })
    const callee = await connect(b)
    expect(await request<ListedCall[]>(callee, 'call_list')).toContainEqual({ room, peerId: a.id, participants: 1 })
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: true })
  })

  it('не раскрывает звонок постороннему и проверяет блокировку перед возвратом', async () => {
    const { a, b, caller, callee } = await pair(), stranger = await newUser()
    const third = await connect(stranger), room = await invite(caller, callee, b.id)
    expect(await request<ListedCall[]>(third, 'call_list')).toEqual([])
    expect(await request<JoinResult>(third, 'call_join', { room })).toMatchObject({ ok: false })
    expect((await media(stranger, room)).statusCode).toBe(403)
    await prisma.block.create({ data: { blockerId: a.id, blockedId: b.id } })
    expect(await request<ListedCall[]>(callee, 'call_list')).toEqual([])
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: false })
  })

  it('групповой звонок живёт с одним участником и перепроверяет членство при входе', async () => {
    const a = await newUser(), b = await newUser()
    const group = await prisma.groupDm.create({ data: {
      name: 'Продолжающийся звонок', ownerId: a.id,
      members: { create: [{ userId: a.id }, { userId: b.id }] },
    } })
    const caller = await connect(a), callee = await connect(b), incoming = event(callee, 'incoming_call')
    caller.emit('call_invite_group', { groupId: group.id })
    const room = (await incoming).room as string
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: true })
    const left = event(caller, 'call_participant_left')
    callee.emit('call_end', { room }); await left
    expect(await request<ListedCall[]>(callee, 'call_list')).toContainEqual({ room, groupId: group.id, peerId: a.id, participants: 1 })
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: true })
    const leftAgain = event(caller, 'call_participant_left')
    callee.emit('call_end', { room }); await leftAgain
    await prisma.groupDmMember.delete({ where: { groupId_userId: { groupId: group.id, userId: b.id } } })
    expect(await request<ListedCall[]>(callee, 'call_list')).toEqual([])
    expect(await request<JoinResult>(callee, 'call_join', { room })).toMatchObject({ ok: false })
  })

  it('старый клиент получает прежний отказ, если собеседник офлайн', async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    const caller = await connect(a, false), unavailable = event(caller, 'call_unavailable')
    caller.emit('call_invite', { toUserId: b.id })
    expect(await unavailable).toMatchObject({ reason: 'offline' })
    const room = 'dmcall:' + [a.id, b.id].sort().join('_')
    expect((await media(a, room)).statusCode).toBe(403)
  })

  it('старый клиент получает прежний таймаут, а комната закрывается', async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    const caller = await connect(a, false), callee = await connect(b)
    let expire: (() => void) | undefined
    const original = globalThis.setTimeout
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 45000) expire = () => callback(...args)
      return original(callback, delay, ...args)
    }) as typeof setTimeout)
    const room = await invite(caller, callee, b.id)
    spy.mockRestore()
    expect(expire).toBeTypeOf('function')
    const unavailable = event(caller, 'call_unavailable')
    expire!()
    expect(await unavailable).toMatchObject({ reason: 'timeout' })
    expect((await media(a, room)).statusCode).toBe(403)
  })

  it('если в звонке остался старый клиент, он получает завершение звонка', async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    const caller = await connect(a, false), callee = await connect(b)
    const room = await invite(caller, callee, b.id)
    expect(await request(callee, 'call_accept', { toUserId: a.id, room })).toEqual({ ok: true })
    const ended = event(caller, 'call_ended')
    callee.emit('call_end', { room })
    expect(await ended).toMatchObject({ room })
    expect((await media(a, room)).statusCode).toBe(403)
  })

  it('отказ закрывает ожидающую комнату старого клиента', async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    const caller = await connect(a, false), callee = await connect(b)
    const room = await invite(caller, callee, b.id)
    const declined = event(caller, 'call_declined')
    callee.emit('call_decline', { toUserId: a.id, room })
    expect(await declined).toMatchObject({ room })
    expect((await media(a, room)).statusCode).toBe(403)
  })


  it('старый участник может вернуться обычным вызовом к клиенту 4.0.2', async () => {
    const a = await newUser(), b = await newUser()
    await prisma.friendship.create({ data: { requesterId: a.id, addresseeId: b.id, status: 'accepted' } })
    const caller = await connect(a), legacy = await connect(b, false)
    const room = await invite(caller, legacy, b.id)
    expect(await request(legacy, 'call_accept', { toUserId: a.id, room })).toEqual({ ok: true })
    const left = event(caller, 'call_participant_left')
    legacy.emit('call_end', { room }); await left
    const accepted = event(legacy, 'call_accepted')
    legacy.emit('call_invite', { toUserId: a.id })
    expect(await accepted).toMatchObject({ room })
    expect((await media(b, room)).statusCode).toBe(200)
  })

  it('старый клиент получает отказ, когда все участники группы офлайн', async () => {
    const a = await newUser(), b = await newUser()
    const group = await prisma.groupDm.create({ data: {
      name: 'Старый клиент', ownerId: a.id,
      members: { create: [{ userId: a.id }, { userId: b.id }] },
    } })
    const caller = await connect(a, false), unavailable = event(caller, 'call_unavailable')
    caller.emit('call_invite_group', { groupId: group.id })
    expect(await unavailable).toMatchObject({ groupId: group.id, reason: 'offline' })
    expect((await media(a, 'dmcall:gdm_' + group.id)).statusCode).toBe(403)
  })

  it('отказ третьего участника не прерывает групповой звонок старого клиента', async () => {
    const a = await newUser(), b = await newUser(), c = await newUser()
    const group = await prisma.groupDm.create({ data: {
      name: 'Смешанные версии', ownerId: a.id,
      members: { create: [{ userId: a.id }, { userId: b.id }, { userId: c.id }] },
    } })
    const caller = await connect(a, false), acceptedPeer = await connect(b), decliningPeer = await connect(c)
    const incomingB = event(acceptedPeer, 'incoming_call'), incomingC = event(decliningPeer, 'incoming_call')
    caller.emit('call_invite_group', { groupId: group.id })
    const room = (await incomingB).room as string
    await incomingC
    expect(await request(acceptedPeer, 'call_accept', { toUserId: a.id, room })).toEqual({ ok: true })
    let declined = false
    caller.once('call_declined', () => { declined = true })
    decliningPeer.emit('call_decline', { toUserId: a.id, room })
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(declined).toBe(false)
    expect((await media(a, room)).statusCode).toBe(200)
    expect((await media(b, room)).statusCode).toBe(200)
  })

})

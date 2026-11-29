import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io, type Socket } from 'socket.io-client'
import * as mediaAdmin from '../src/lib/tarnmediaAdmin'
import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

describe('group and room scale regressions', () => {
  let app: FastifyInstance, url: string, users: TestUser[], channelId: string, serverId: string
  const sockets: Socket[] = []
  const connect = (user: TestUser) => new Promise<Socket>((resolve, reject) => {
    const socket = io(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false })
    sockets.push(socket)
    socket.once('connect', () => resolve(socket)); socket.once('connect_error', reject)
  })
  const event = (socket: Socket, name: string) => new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Missing ${name}`)), 3000)
    socket.once(name, data => { clearTimeout(timer); resolve(data) })
  })
  const ack = (socket: Socket, name: string, data: unknown) => new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
    socket.timeout(3000).emit(name, data, (error: Error | null, result: { ok: boolean; error?: string }) => error ? reject(error) : resolve(result))
  })
  const media = (user: TestUser, room: string) => app.inject({ method: 'GET', url: `/media/session?room=${encodeURIComponent(room)}`, headers: authHeader(user) })

  beforeAll(async () => {
    vi.stubEnv('TARNMEDIA_JWT_SECRET', 'test-tarnmedia-jwt-secret-long-enough-for-hs256')
    vi.stubEnv('TARNMEDIA_CONTROL_SECRET', 'test-tarnmedia-control-secret-long-enough-for-hs256')
    vi.stubEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')
    app = await makeApp(); await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    users = [await registerUser(app)]
    for (let i = 1; i < 11; i++) {
      const username = `scale_${randomUUID().slice(0,8)}`
      const row = await prisma.user.create({ data: { username, usernameLower: username, passwordHash: 'unused-test-password', notifyCall: false } })
      const session = await prisma.session.create({ data: { userId: row.id } })
      users.push({ id: row.id, username: row.username, token: jwt.sign({ userId: row.id, username: row.username, sessionVersion: row.sessionVersion, sid: session.id }, process.env.JWT_SECRET!, { expiresIn: '1h' }) })
    }
    await prisma.friendship.createMany({ data: users.slice(1).map(u => ({ requesterId: users[0].id, addresseeId: u.id, status: 'accepted' })) })
    const server = await prisma.server.create({ data: { name: 'Scale regression', ownerId: users[0].id, memberships: { create: users.map(u => ({ userId: u.id })) }, channels: { create: { name: 'Voice', type: 'voice' } } }, include: { channels: true } })
    serverId = server.id; channelId = server.channels[0].id
  })
  afterAll(async () => { sockets.forEach(s => s.close()); vi.restoreAllMocks(); vi.unstubAllEnvs(); await closeApp(app) })

  it('keeps all nine peers authorized when the tenth rejoins an ongoing group call', async () => {
    const group = await prisma.groupDm.create({ data: { name: 'Ten peers', ownerId: users[0].id, members: { create: users.slice(0,10).map(u => ({ userId: u.id })) } } })
    const clients = await Promise.all(users.slice(0,10).map(connect)), room = `dmcall:gdm_${group.id}`
    const invitations = clients.slice(1).map(s => event(s, 'incoming_call'))
    clients[0].emit('call_invite_group', { groupId: group.id }); await Promise.all(invitations)
    for (const s of clients.slice(1)) expect(await ack(s, 'call_accept', { toUserId: users[0].id, room })).toMatchObject({ ok: true })
    const left = event(clients[0], 'call_participant_left'); clients[9].emit('call_end', { room }); await left
    expect((await media(users[1], room)).statusCode).toBe(200)
    const block = await prisma.block.create({ data: { blockerId: users[1].id, blockedId: users[9].id } })
    const denied = event(clients[9], 'call_unavailable'); clients[9].emit('call_invite_group', { groupId: group.id })
    expect(await denied).toMatchObject({ reason: 'blocked' })
    expect((await media(users[9], room)).statusCode).toBe(403)
    expect((await media(users[1], room)).statusCode).toBe(200)
    await prisma.block.delete({ where: { id: block.id } })
    const rejoined = event(clients[9], 'call_accepted'); clients[9].emit('call_invite_group', { groupId: group.id }); await rejoined
    expect((await media(users[9], room)).statusCode).toBe(200)
    for (const user of users.slice(0,9)) expect((await media(user, room)).statusCode).toBe(200)
    clients.forEach(s => s.close())
  })

  it('serializes parallel additions and idempotent repeats at the ten-member boundary', async () => {
    const group = await prisma.groupDm.create({ data: { name: 'Nine peers', ownerId: users[0].id, members: { create: users.slice(0,9).map(u => ({ userId: u.id })) } } })
    const add = (user: TestUser) => app.inject({ method: 'POST', url: `/group-dms/${group.id}/members`, headers: authHeader(users[0]), payload: { memberIds: [user.id] } })
    const responses = await Promise.all(users.slice(9).map(add))
    expect(responses.map(r => r.statusCode).sort()).toEqual([200,400])
    expect(await prisma.groupDmMember.count({ where: { groupId: group.id } })).toBe(10)
    const winner = users[9 + responses.findIndex(r => r.statusCode === 200)]
    expect((await add(winner)).statusCode).toBe(200)
    expect(await prisma.groupDmMember.count({ where: { groupId: group.id } })).toBe(10)
  })

  it('rejects full voice and spatial rooms before granting media, preserving an existing room', async () => {
    vi.spyOn(mediaAdmin, 'mediaRoomParticipantLimit').mockResolvedValue(2)
    const clients = await Promise.all(users.slice(0,3).map(connect))
    expect(await ack(clients[0], 'voice_join', channelId)).toEqual({ ok: true })
    expect(await ack(clients[1], 'voice_join', channelId)).toEqual({ ok: true })
    expect(await ack(clients[2], 'voice_join', channelId)).toEqual({ ok: false, error: 'Комната заполнена' })
    expect((await media(users[2], channelId)).statusCode).toBe(403)
    const replacement = await connect(users[0])
    expect(await ack(replacement, 'voice_join', channelId)).toEqual({ ok: true })
    const room = `spatial:${serverId}`
    for (const s of clients.slice(1)) expect(await ack(s, 'spatial_join', { room, x: .5, y: .5 })).toEqual({ ok: true })
    expect(await ack(replacement, 'spatial_join', { room, x: .5, y: .5 })).toEqual({ ok: false, error: 'Комната заполнена' })
    expect((await media(users[0], room)).statusCode).toBe(403)
    expect((await media(users[0], channelId)).statusCode).toBe(200)
    clients.forEach(s => s.close()); replacement.close(); vi.restoreAllMocks()
  })
})

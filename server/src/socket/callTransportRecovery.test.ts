import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Server, Socket } from 'socket.io'
import type { SocketContext } from './context'

const mocks = vi.hoisted(() => ({
  prisma: {
    groupDmMember: { findUnique: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  canContact: vi.fn(), isBlocked: vi.fn(), blockedAmong: vi.fn(),
  recordMissedCall: vi.fn(), grantCallAccess: vi.fn(), revokeCallAccess: vi.fn(), revokeCallRoom: vi.fn(),
  deleteMediaRoom: vi.fn(), removeUserFromMediaRoom: vi.fn(), hasPushTarget: vi.fn(),
  hasForeground: vi.fn(), isConnected: vi.fn(),
  broadcastVoiceState: vi.fn(), ejectUserFromVoiceAndSpatial: vi.fn(), removeFromSpatial: vi.fn(), removeFromVoice: vi.fn(),
  sendPushToUser: vi.fn(),
}))
vi.mock('../lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('../lib/friendship', () => ({ canContact: mocks.canContact }))
vi.mock('../lib/blocks', () => ({ isBlocked: mocks.isBlocked, blockedAmong: mocks.blockedAmong }))
vi.mock('../lib/push', () => ({ sendPushToUser: mocks.sendPushToUser, hasPushTarget: mocks.hasPushTarget }))
vi.mock('../lib/missedCall', () => ({ recordMissedCall: mocks.recordMissedCall }))
vi.mock('../lib/callGrants', () => ({ grantCallAccess: mocks.grantCallAccess, revokeCallAccess: mocks.revokeCallAccess, revokeCallRoom: mocks.revokeCallRoom }))
vi.mock('../lib/mediaAdmin', () => ({ deleteMediaRoom: mocks.deleteMediaRoom, removeUserFromMediaRoom: mocks.removeUserFromMediaRoom }))
vi.mock('./presence', () => ({ hasForeground: mocks.hasForeground, isConnected: mocks.isConnected }))
vi.mock('./mediaRooms', () => ({ broadcastVoiceState: mocks.broadcastVoiceState, ejectUserFromVoiceAndSpatial: mocks.ejectUserFromVoiceAndSpatial, removeFromSpatial: mocks.removeFromSpatial, removeFromVoice: mocks.removeFromVoice }))

import { cleanupCallsOnDisconnect, endCallsBetween, registerCallHandlers, resumeCallsAfterReconnect } from './calls'

type FakeSocket = Socket & { events: Map<string, (...args: unknown[]) => unknown>; rooms: Set<string>; out: Array<[string, unknown]> }
const sockets = new Map<string, FakeSocket>()
const io = {
  sockets: { sockets },
  to: vi.fn(() => ({ emit: vi.fn() })),
} as unknown as Server
let pairSequence = 0

function fakeSocket(id: string, userId: string, token: string, persistent = true): FakeSocket {
  const socket = {
    id, connected: true, data: { user: { userId }, supportsPersistentCalls: persistent },
    handshake: { auth: { token } }, events: new Map(), rooms: new Set<string>(), out: [] as Array<[string, unknown]>,
    on(this: FakeSocket, event: string, handler: (...args: unknown[]) => unknown) { this.events.set(event, handler); return this },
    emit(this: FakeSocket, event: string, payload: unknown) { this.out.push([event, payload]); return this },
    join(this: FakeSocket, room: string) { this.rooms.add(room); return Promise.resolve() },
    leave(this: FakeSocket, room: string) { this.rooms.delete(room); return Promise.resolve() },
    to: (_room: string) => ({ emit: vi.fn() }),
  } as unknown as FakeSocket
  sockets.set(id, socket)
  return socket
}

function context(socket: FakeSocket, userId: string, username: string, token: string, sessionVersion = 0): SocketContext {
  const on = ((event: string, handler: (...args: unknown[]) => unknown) => { socket.events.set(event, handler) }) as SocketContext['on']
  return { io, socket, user: { userId, username, sessionVersion, isGlobalAdmin: false }, displayName: username, on }
}

async function activePair() {
  const n = ++pairSequence, alice = `alice-${n}`, bob = `bob-${n}`
  const caller = fakeSocket(`caller-${n}`, alice, `token-a-${n}`), callee = fakeSocket(`callee-${n}`, bob, `token-b-${n}`)
  const callerCtx = context(caller, alice, 'Alice', `token-a-${n}`), calleeCtx = context(callee, bob, 'Bob', `token-b-${n}`)
  registerCallHandlers(callerCtx); registerCallHandlers(calleeCtx)
  await caller.events.get('call_invite')!({ toUserId: bob })
  const room = `dmcall:${alice}_${bob}`
  let result: unknown
  await callee.events.get('call_accept')!({ toUserId: alice, room }, (value: unknown) => { result = value })
  expect(result).toEqual({ ok: true })
  return { caller, callee, callerCtx, calleeCtx, room, alice, bob, callerToken: `token-a-${n}`, calleeToken: `token-b-${n}` }
}

describe('call socket transport recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.canContact.mockResolvedValue(true); mocks.blockedAmong.mockResolvedValue(new Set())
    mocks.isBlocked.mockResolvedValue(false); mocks.hasPushTarget.mockResolvedValue(true)
    mocks.hasForeground.mockReturnValue(true); mocks.isConnected.mockReturnValue(true)
    mocks.sendPushToUser.mockResolvedValue(undefined)
    mocks.prisma.groupDmMember.findUnique.mockResolvedValue(null)
    mocks.removeUserFromMediaRoom.mockResolvedValue(undefined); mocks.deleteMediaRoom.mockResolvedValue(undefined)
  })
  afterEach(() => { sockets.clear(); vi.clearAllMocks(); vi.useRealTimers() })

  it('retains grant and adopts old socket for same session within grace', async () => {
    const { caller, callee, room, bob, calleeToken } = await activePair()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'transport close')
    await vi.advanceTimersByTimeAsync(800)
    expect(mocks.revokeCallAccess).not.toHaveBeenCalledWith(room, 'bob')
    expect(mocks.removeUserFromMediaRoom).not.toHaveBeenCalled()
    const resumed = fakeSocket('callee-new', bob, calleeToken)
    resumeCallsAfterReconnect(context(resumed, bob, 'Bob', calleeToken))
    expect(resumed.rooms.has(`call:${room}`)).toBe(true)
    resumed.events.set('call_end', () => undefined)
    expect(caller.rooms.has(`call:${room}`)).toBe(true)
  })

  it('expires the participant and grant after 15 seconds', async () => {
    const { callee, room, bob, calleeToken } = await activePair()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'ping timeout')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.revokeCallAccess).toHaveBeenCalledWith(room, bob)
    expect(mocks.removeUserFromMediaRoom).toHaveBeenCalledWith(room, bob, 'Bob')
  })

  it('cleans up immediately for explicit namespace disconnect', async () => {
    const { callee, room, bob, calleeToken } = await activePair()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'server namespace disconnect')
    expect(mocks.revokeCallAccess).toHaveBeenCalledWith(room, bob)
    expect(mocks.removeUserFromMediaRoom).toHaveBeenCalledWith(room, bob, 'Bob')
  })

  it('does not let a different token inherit the pending socket', async () => {
    const { callee, room, bob, calleeToken } = await activePair()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'transport close')
    const other = fakeSocket('other-device', bob, `${calleeToken}-other`)
    registerCallHandlers(context(other, bob, 'Bob', `${calleeToken}-other`))
    resumeCallsAfterReconnect(context(other, bob, 'Bob', `${calleeToken}-other`))
    mocks.revokeCallAccess.mockClear()
    await other.events.get('call_end')!({ room })
    expect(other.rooms.has(`call:${room}`)).toBe(false)
    expect(mocks.revokeCallAccess).not.toHaveBeenCalledWith(room, bob)
  })

  it('does not resurrect a call closed while reconnect was pending', async () => {
    const { caller, callee, room, bob, calleeToken } = await activePair()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'transport close')
    caller.events.get('call_end')!({ room })
    const resumed = fakeSocket('callee-new', bob, calleeToken)
    resumeCallsAfterReconnect(context(resumed, bob, 'Bob', calleeToken))
    expect(resumed.rooms.has(`call:${room}`)).toBe(false)
    expect(mocks.revokeCallRoom).toHaveBeenCalledWith(room)
  })

  it('removes a pending participant when the pair is blocked', async () => {
    const { caller, room, alice, bob, callerToken } = await activePair()
    sockets.delete(caller.id)
    cleanupCallsOnDisconnect(context(caller, alice, 'Alice', callerToken), 'transport close')
    endCallsBetween(io, alice, bob)
    const resumed = fakeSocket('caller-new', alice, callerToken)
    resumeCallsAfterReconnect(context(resumed, alice, 'Alice', callerToken))
    expect(resumed.rooms.has(`call:${room}`)).toBe(false)
    expect(mocks.revokeCallAccess).toHaveBeenCalledWith(room, alice)
  })

  it('keeps the participant when the client returned before the server noticed the break', async () => {
    const { callee, room, bob, calleeToken } = await activePair()
    // Клиент вернулся раньше сервера и попросил вернуть членство в звонок.
    const resumed = fakeSocket('callee-new', bob, calleeToken)
    registerCallHandlers(context(resumed, bob, 'Bob', calleeToken))
    let result: unknown
    await resumed.events.get('call_resume')!({ room }, (value: unknown) => { result = value })
    expect(result).toEqual({ ok: true, room })
    expect(resumed.rooms.has(`call:${room}`)).toBe(true)
    expect(mocks.grantCallAccess).toHaveBeenCalledWith(room, bob)

    // Поздний таймаут старого сокета не должен выкинуть из звонка того, кто на связи.
    mocks.revokeCallAccess.mockClear()
    mocks.removeUserFromMediaRoom.mockClear()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'ping timeout')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.revokeCallAccess).not.toHaveBeenCalledWith(room, bob)
    expect(mocks.removeUserFromMediaRoom).not.toHaveBeenCalled()
  })

  it('returns the participant to a call that lost him after the grace window', async () => {
    const { callee, room, bob, calleeToken } = await activePair()
    sockets.delete(callee.id)
    cleanupCallsOnDisconnect(context(callee, bob, 'Bob', calleeToken), 'transport close')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(mocks.revokeCallAccess).toHaveBeenCalledWith(room, bob)

    const resumed = fakeSocket('callee-new', bob, calleeToken)
    registerCallHandlers(context(resumed, bob, 'Bob', calleeToken))
    let result: unknown
    await resumed.events.get('call_resume')!({ room }, (value: unknown) => { result = value })
    expect(result).toEqual({ ok: true, room })
    // Грант на медиа-комнату возвращён — медиа-сессия снова выдаётся.
    expect(mocks.grantCallAccess).toHaveBeenCalledWith(room, bob)
  })

  it('returns to a call that is waiting for the participant', async () => {
    const { caller, room, bob, calleeToken } = await activePair()
    // Собеседник вышел: звонок остался ждать — вернуться в него можно.
    caller.events.get('call_end')!({ room })
    const resumed = fakeSocket('callee-new', bob, calleeToken)
    registerCallHandlers(context(resumed, bob, 'Bob', calleeToken))
    let result: unknown
    await resumed.events.get('call_resume')!({ room }, (value: unknown) => { result = value })
    expect(result).toEqual({ ok: true, room })
  })

  it('does not resurrect a call that was closed', async () => {
    const { caller, callee, room, bob, calleeToken } = await activePair()
    // Звонок закрыт: ушли оба.
    caller.events.get('call_end')!({ room })
    callee.events.get('call_end')!({ room })
    const resumed = fakeSocket('callee-new', bob, calleeToken)
    registerCallHandlers(context(resumed, bob, 'Bob', calleeToken))
    let result: unknown
    await resumed.events.get('call_resume')!({ room }, (value: unknown) => { result = value })
    expect(result).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('does not let a blocked participant back into the call', async () => {
    const { room, bob, calleeToken } = await activePair()
    mocks.blockedAmong.mockResolvedValue(new Set([bob]))
    mocks.grantCallAccess.mockClear()
    const resumed = fakeSocket('callee-new', bob, calleeToken)
    registerCallHandlers(context(resumed, bob, 'Bob', calleeToken))
    let result: unknown
    await resumed.events.get('call_resume')!({ room }, (value: unknown) => { result = value })
    expect(result).toEqual({ ok: false, reason: 'unavailable' })
    expect(mocks.grantCallAccess).not.toHaveBeenCalledWith(room, bob)
  })
})

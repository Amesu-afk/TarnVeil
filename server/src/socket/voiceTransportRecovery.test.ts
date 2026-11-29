import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Server, Socket } from 'socket.io'
import type { SocketContext } from './context'

const mocks = vi.hoisted(() => ({
  voiceRooms: new Map<string, Map<string, { userId: string; username: string; displayName: string }>>(),
  removeFromVoice: vi.fn(),
  broadcastVoiceState: vi.fn(),
  // Перечитывание прав при resume (L4): по умолчанию разрешаем, конкретные тесты
  // отказывают через channelAccessOk/muted.
  channelAccessOk: true,
  muted: false,
}))

vi.mock('./mediaRooms', () => ({
  voiceRooms: mocks.voiceRooms,
  removeFromVoice: mocks.removeFromVoice,
  broadcastVoiceState: mocks.broadcastVoiceState,
}))
vi.mock('../lib/channelAccess', () => ({
  authorizeChannelAccess: vi.fn(async () =>
    mocks.channelAccessOk
      ? { ok: true, channelId: 'ch', serverId: 'srv', type: 'voice', isPrivate: false, role: 'member', isGlobalAdmin: false, canAccessPrivate: false }
      : { ok: false, status: 403 as const, error: 'Нет доступа к этому каналу' }
  ),
}))
vi.mock('../lib/perms', () => ({
  isUserMuted: vi.fn(async () => ({ muted: mocks.muted })),
}))

import { grantMediaPresence, hasMediaPresence } from '../lib/mediaPresence'
import { holdVoiceForReconnect, resumeVoiceAfterReconnect, VOICE_RECONNECT_GRACE_MS } from './voiceRecovery'

const io = { sockets: { sockets: new Map() } } as unknown as Server
let sequence = 0

function fakeSocket(id: string, token: string): Socket {
  return { id, handshake: { auth: { token } }, data: {} } as unknown as Socket
}

function context(socket: Socket, userId: string, username: string, token: string, sessionVersion = 3): SocketContext {
  const on = (() => undefined) as SocketContext['on']
  return { io, socket, user: { userId, username, sessionVersion, isGlobalAdmin: false }, displayName: username, on }
}

// Каждый тест живёт в своей комнате и со своим пользователем: voiceRooms и
// медиа-присутствие — модульные синглтоны, иначе они протекали бы между тестами.
// Членство и присутствие выдаются так же, как это делает voice_join.
function activeVoiceMember() {
  sequence += 1
  const channelId = `channel-${sequence}`
  const userId = `user-${sequence}`
  const token = `token-${sequence}`
  const socket = fakeSocket(`socket-${sequence}`, token)
  const ctx = context(socket, userId, 'Alice', token)
  mocks.voiceRooms.set(channelId, new Map([[
    socket.id,
    { userId, username: 'Alice', displayName: 'Alice' },
  ]]))
  grantMediaPresence(channelId, userId, socket.id)
  return { channelId, userId, token, socket, ctx }
}

describe('voice channel transport recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.voiceRooms.clear()
    mocks.removeFromVoice.mockReset()
    mocks.broadcastVoiceState.mockReset()
    mocks.channelAccessOk = true
    mocks.muted = false
  })
  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
  })

  it('keeps membership and presence through a transport flap', () => {
    const { channelId, userId, socket, ctx } = activeVoiceMember()
    mocks.removeFromVoice.mockReturnValue(false)

    expect(holdVoiceForReconnect(ctx, 'transport close')).toBe(true)
    expect(mocks.voiceRooms.get(channelId)?.has(socket.id)).toBe(true)
    expect(mocks.removeFromVoice).not.toHaveBeenCalled()
    expect(hasMediaPresence(channelId, userId)).toBe(true)
  })

  it('drops the member when the grace expires without a reconnect', () => {
    const { socket, ctx } = activeVoiceMember()
    mocks.removeFromVoice.mockReturnValue(true)

    expect(holdVoiceForReconnect(ctx, 'ping timeout')).toBe(true)
    vi.advanceTimersByTime(VOICE_RECONNECT_GRACE_MS - 1_000)
    expect(mocks.removeFromVoice).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(mocks.removeFromVoice).toHaveBeenCalledWith(socket.id)
    expect(mocks.broadcastVoiceState).toHaveBeenCalledWith(io)
  })

  it('leaves immediately for an explicit disconnect', () => {
    const { ctx } = activeVoiceMember()
    expect(holdVoiceForReconnect(ctx, 'client namespace disconnect')).toBe(false)
    expect(holdVoiceForReconnect(ctx, 'server namespace disconnect')).toBe(false)
  })

  it('ignores a socket that is not in a voice channel', () => {
    const socket = fakeSocket('lonely', 'token')
    expect(holdVoiceForReconnect(context(socket, 'lonely-user', 'Bob', 'token'), 'transport close')).toBe(false)
  })

  it('moves membership and presence to the session that comes back', async () => {
    const { channelId, userId, token, socket, ctx } = activeVoiceMember()
    expect(holdVoiceForReconnect(ctx, 'transport close')).toBe(true)

    const resumed = fakeSocket(`socket-${sequence}-new`, token)
    await resumeVoiceAfterReconnect(context(resumed, userId, 'Alice', token))

    expect(mocks.voiceRooms.get(channelId)?.has(socket.id)).toBe(false)
    expect(mocks.voiceRooms.get(channelId)?.get(resumed.id)).toMatchObject({ userId, username: 'Alice' })
    expect(hasMediaPresence(channelId, userId)).toBe(true)
    expect(mocks.broadcastVoiceState).toHaveBeenCalledWith(io)

    // Истёкшее окно не должно снять уже восстановленного участника.
    mocks.removeFromVoice.mockReturnValue(false)
    vi.advanceTimersByTime(VOICE_RECONNECT_GRACE_MS * 2)
    expect(mocks.removeFromVoice).not.toHaveBeenCalled()
  })

  it('does not hand the membership to another device session', async () => {
    const { channelId, userId, token, socket, ctx } = activeVoiceMember()
    expect(holdVoiceForReconnect(ctx, 'transport close')).toBe(true)

    const other = fakeSocket('other-device', `${token}-other`)
    await resumeVoiceAfterReconnect(context(other, userId, 'Alice', `${token}-other`))

    expect(mocks.voiceRooms.get(channelId)?.has(socket.id)).toBe(true)
    expect(mocks.voiceRooms.get(channelId)?.has(other.id)).toBe(false)
  })

  it('does not hand the membership across a session version change', async () => {
    const { channelId, userId, token, socket, ctx } = activeVoiceMember()
    expect(holdVoiceForReconnect(ctx, 'transport close')).toBe(true)

    const resumed = fakeSocket('resumed', token)
    await resumeVoiceAfterReconnect(context(resumed, userId, 'Alice', token, 4))

    expect(mocks.voiceRooms.get(channelId)?.has(socket.id)).toBe(true)
    expect(mocks.voiceRooms.get(channelId)?.has(resumed.id)).toBe(false)
  })

  // L4 (аудит 2026-11-29): кик/мут/понижение внутри grace-окна обязаны отказать
  // в восстановлении наследства — раньше право читалось только на hold, а resume
  // вернул бы участника по устаревшему состоянию.
  it('refuses to restore when access was revoked during the grace window', async () => {
    const { channelId, userId, token, socket, ctx } = activeVoiceMember()
    expect(holdVoiceForReconnect(ctx, 'transport close')).toBe(true)

    mocks.channelAccessOk = false // участник выгнан/баннут, пока сокет переподключался
    const resumed = fakeSocket(`socket-${sequence}-revoked`, token)
    await resumeVoiceAfterReconnect(context(resumed, userId, 'Alice', token))

    expect(mocks.voiceRooms.get(channelId)?.has(resumed.id)).toBe(false)
    expect(mocks.voiceRooms.get(channelId)?.has(socket.id)).toBe(true) // pending долежит до expire
    expect(mocks.broadcastVoiceState).not.toHaveBeenCalled()

    // Обычная expire-очистка убирает старого участника, если новый не вернулся.
    mocks.removeFromVoice.mockReturnValue(true)
    vi.advanceTimersByTime(VOICE_RECONNECT_GRACE_MS)
    expect(mocks.removeFromVoice).toHaveBeenCalledWith(socket.id)
  })

  it('refuses to restore a muted participant', async () => {
    const { channelId, userId, token, socket, ctx } = activeVoiceMember()
    expect(holdVoiceForReconnect(ctx, 'transport close')).toBe(true)

    mocks.muted = true
    const resumed = fakeSocket(`socket-${sequence}-muted`, token)
    await resumeVoiceAfterReconnect(context(resumed, userId, 'Alice', token))

    expect(mocks.voiceRooms.get(channelId)?.has(resumed.id)).toBe(false)
    expect(mocks.voiceRooms.get(channelId)?.has(socket.id)).toBe(true)
  })
})

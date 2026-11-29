import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Server } from 'socket.io'
import type { SocketContext } from './context'

const mocks = vi.hoisted(() => ({
  authorizeChannelAccess: vi.fn(),
  grantMediaPresence: vi.fn(),
  mediaRoomParticipantLimit: vi.fn(),
  endActiveCallsForSocket: vi.fn(),
  broadcastVoiceState: vi.fn(),
  ejectUserFromVoiceAndSpatial: vi.fn(),
  removeFromSpatial: vi.fn(() => [] as string[]),
  removeFromVoice: vi.fn(() => false),
  voiceRooms: new Map<string, Map<string, { userId: string; username: string; displayName: string }>>(),
}))

vi.mock('../lib/channelAccess', () => ({ authorizeChannelAccess: mocks.authorizeChannelAccess }))
vi.mock('../lib/mediaPresence', () => ({ grantMediaPresence: mocks.grantMediaPresence }))
vi.mock('../lib/tarnmediaAdmin', () => ({ mediaRoomParticipantLimit: mocks.mediaRoomParticipantLimit }))
vi.mock('./calls', () => ({ endActiveCallsForSocket: mocks.endActiveCallsForSocket }))
vi.mock('./mediaRooms', () => ({
  voiceRooms: mocks.voiceRooms,
  broadcastVoiceState: mocks.broadcastVoiceState,
  ejectUserFromVoiceAndSpatial: mocks.ejectUserFromVoiceAndSpatial,
  removeFromSpatial: mocks.removeFromSpatial,
  removeFromVoice: mocks.removeFromVoice,
}))

import { registerVoiceHandlers } from './voice'

type Ack = { ok: true } | { ok: false; error: string }

function voiceContext() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const socket = {
    id: 'socket-1',
    data: {},
    disconnected: false,
    leave: vi.fn(),
  }
  const on = ((event: string, handler: (...args: unknown[]) => unknown) => handlers.set(event, handler)) as SocketContext['on']
  const context: SocketContext = {
    io: {} as Server,
    socket: socket as unknown as SocketContext['socket'],
    user: { userId: 'user-1', username: 'user', sessionVersion: 0, isGlobalAdmin: false },
    displayName: 'User',
    on,
  }
  registerVoiceHandlers(context)
  return { handlers, socket }
}

async function join(handlers: Map<string, (...args: unknown[]) => unknown>, channelId: string): Promise<Ack> {
  let result: Ack | undefined
  await handlers.get('voice_join')!(channelId, (value: Ack) => { result = value })
  return result!
}

const allowedVoice = {
  ok: true as const,
  channelId: 'voice-1',
  serverId: 'server-1',
  type: 'voice',
  isPrivate: true,
  role: 'moderator' as const,
  isGlobalAdmin: false,
  canAccessPrivate: true,
}

describe('voice_join использует общую авторизацию канала', () => {
  beforeEach(() => {
    mocks.voiceRooms.clear()
    vi.clearAllMocks()
    mocks.mediaRoomParticipantLimit.mockResolvedValue(25)
    mocks.removeFromSpatial.mockReturnValue([])
    mocks.removeFromVoice.mockReturnValue(false)
  })

  it('отказ helper не создаёт voice membership и media presence', async () => {
    mocks.authorizeChannelAccess.mockResolvedValue({ ok: false, status: 403, error: 'Нет доступа' })
    const { handlers } = voiceContext()

    expect(await join(handlers, 'private-voice')).toEqual({ ok: false, error: 'Нет доступа' })
    expect(mocks.authorizeChannelAccess).toHaveBeenCalledWith('private-voice', expect.objectContaining({ userId: 'user-1' }))
    expect(mocks.voiceRooms.size).toBe(0)
    expect(mocks.grantMediaPresence).not.toHaveBeenCalled()
  })

  it('неголосовой канал отклоняется после авторизации', async () => {
    mocks.authorizeChannelAccess.mockResolvedValue({ ...allowedVoice, type: 'text' })
    const { handlers } = voiceContext()

    expect(await join(handlers, 'text-channel')).toMatchObject({ ok: false })
    expect(mocks.grantMediaPresence).not.toHaveBeenCalled()
  })

  it('разрешённый voice получает membership и presence', async () => {
    mocks.authorizeChannelAccess.mockResolvedValue(allowedVoice)
    const { handlers, socket } = voiceContext()

    expect(await join(handlers, 'voice-1')).toEqual({ ok: true })
    expect(mocks.voiceRooms.get('voice-1')?.get(socket.id)).toMatchObject({ userId: 'user-1' })
    expect(mocks.grantMediaPresence).toHaveBeenCalledWith('voice-1', 'user-1', socket.id)
    expect(mocks.broadcastVoiceState).toHaveBeenCalledTimes(1)
  })

  it('идемпотентный повтор тоже перепроверяет доступ', async () => {
    mocks.authorizeChannelAccess.mockResolvedValue({ ok: false, status: 403, error: 'Доступ отозван' })
    const { handlers, socket } = voiceContext()
    mocks.voiceRooms.set('voice-1', new Map([[socket.id, { userId: 'user-1', username: 'user', displayName: 'User' }]]))

    expect(await join(handlers, 'voice-1')).toMatchObject({ ok: false })
    expect(mocks.grantMediaPresence).not.toHaveBeenCalled()
  })
})

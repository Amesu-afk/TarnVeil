import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Server, Socket } from 'socket.io'

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  removeUserFromMediaRoom: vi.fn(),
}))

vi.mock('../lib/prisma', () => ({ prisma: { $queryRaw: mocks.queryRaw } }))
vi.mock('../lib/mediaAdmin', () => ({ removeUserFromMediaRoom: mocks.removeUserFromMediaRoom }))

import {
  ejectUserFromServerVoice,
  sendVoiceStateToSocket,
  spatialRooms,
  voiceRooms,
  voiceStateForSocket,
  type VoiceStateSnapshot,
} from './mediaRooms'
import { grantMediaPresence, hasMediaPresence } from '../lib/mediaPresence'

const snapshot: VoiceStateSnapshot = {
  channels: new Map([
    ['public', { id: 'public', serverId: 'server-1', type: 'voice', isPrivate: false, ownerId: 'owner-1' }],
    ['private', { id: 'private', serverId: 'server-1', type: 'voice', isPrivate: true, ownerId: 'owner-1' }],
  ]),
  serverMembers: new Map([
    ['server-1', new Map([
      ['member-1', 'member'],
      ['moderator-1', 'moderator'],
      ['owner-1', 'member'],
    ])],
  ]),
}

function activeRooms() {
  voiceRooms.set('public', new Map([
    ['socket-public', { userId: 'member-1', username: 'member', displayName: 'Member' }],
  ]))
  voiceRooms.set('private', new Map([
    ['socket-private', { userId: 'moderator-1', username: 'moderator', displayName: 'Moderator' }],
  ]))
}

describe('voice_state и приватные голосовые каналы', () => {
  afterEach(() => {
    voiceRooms.clear()
    spatialRooms.clear()
    vi.clearAllMocks()
  })

  it('обычный участник видит public, но не ID и участников private', () => {
    activeRooms()
    const state = voiceStateForSocket({ userId: 'member-1', isGlobalAdmin: false }, snapshot)
    expect(Object.keys(state)).toEqual(['public'])
    expect(state.public[0]).toMatchObject({ userId: 'member-1' })
    expect(state).not.toHaveProperty('private')
  })

  it.each([
    ['moderator-1', 'moderator'],
    ['owner-1', 'member'],
  ] as const)('%s видит оба канала благодаря effective role', (userId, _membershipRole) => {
    activeRooms()
    const state = voiceStateForSocket({ userId, isGlobalAdmin: false }, snapshot)
    expect(Object.keys(state)).toEqual(['public', 'private'])
  })

  it('глобальный админ без membership видит оба канала', () => {
    activeRooms()
    const state = voiceStateForSocket({ userId: 'global-1', isGlobalAdmin: true }, snapshot)
    expect(Object.keys(state)).toEqual(['public', 'private'])
  })

  it('посторонний не получает ни одного голосового канала', () => {
    activeRooms()
    expect(voiceStateForSocket({ userId: 'outsider-1', isGlobalAdmin: false }, snapshot)).toEqual({})
  })

  it('sendVoiceStateToSocket читает один SQL snapshot и фильтрует private', async () => {
    activeRooms()
    mocks.queryRaw.mockResolvedValue([
      { channelId: 'public', serverId: 'server-1', type: 'voice', isPrivate: false, ownerId: 'owner-1', userId: 'member-1', role: 'member' },
      { channelId: 'private', serverId: 'server-1', type: 'voice', isPrivate: true, ownerId: 'owner-1', userId: 'member-1', role: 'member' },
      { channelId: 'private', serverId: 'server-1', type: 'voice', isPrivate: true, ownerId: 'owner-1', userId: 'moderator-1', role: 'moderator' },
    ])
    const emit = vi.fn()
    const socket = { data: { user: { userId: 'member-1', isGlobalAdmin: false } }, emit } as unknown as Socket

    await sendVoiceStateToSocket(socket)

    expect(mocks.queryRaw).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0]).toBe('voice_state')
    expect(Object.keys(emit.mock.calls[0][1])).toEqual(['public'])
  })

  it('role downgrade не выселяет из публичной spatial-комнаты', () => {
    const emit = vi.fn()
    const io = {
      sockets: { sockets: new Map() },
      to: vi.fn(() => ({ emit })),
    } as unknown as Server
    spatialRooms.set('spatial:server-1', new Map([
      ['spatial-socket', { userId: 'moderator-1', username: 'moderator', name: 'Moderator', avatarUrl: null, x: 0.5, y: 0.5 }],
    ]))

    ejectUserFromServerVoice(io, 'moderator-1', 'server-1', [], 'role_changed')

    expect(spatialRooms.get('spatial:server-1')?.has('spatial-socket')).toBe(true)
    expect(emit).not.toHaveBeenCalledWith('spatial_left', { userId: 'moderator-1' })
  })

  it('role downgrade eject покрывает все переданные каналы и снимает presence', () => {
    const emit = vi.fn()
    const io = {
      sockets: { sockets: new Map() },
      to: vi.fn(() => ({ emit })),
    } as unknown as Server
    const channelIds = ['private-a', 'private-b']
    for (const channelId of channelIds) {
      voiceRooms.set(channelId, new Map([
        [`socket-${channelId}`, { userId: 'moderator-1', username: 'moderator', displayName: 'Moderator' }],
      ]))
      grantMediaPresence(channelId, 'moderator-1', `socket-${channelId}`)
    }

    ejectUserFromServerVoice(io, 'moderator-1', 'server-1', channelIds, 'role_changed')

    for (const channelId of channelIds) {
      expect(voiceRooms.has(channelId)).toBe(false)
      expect(hasMediaPresence(channelId, 'moderator-1')).toBe(false)
      expect(mocks.removeUserFromMediaRoom).toHaveBeenCalledWith(channelId, 'moderator-1', 'moderator')
      expect(emit).toHaveBeenCalledWith('voice_force_leave', { channelId, reason: 'role_changed' })
    }
  })
})

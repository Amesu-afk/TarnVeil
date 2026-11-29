import { afterEach, describe, expect, it } from 'vitest'
import jwt from 'jsonwebtoken'
import { createTarnMediaSession } from './mediaSessions'
import type { ActiveUser } from './requireActiveUser'

const originalEnv = { ...process.env }

afterEach(() => {
  process.env = { ...originalEnv }
})

describe('TarnMedia media sessions', () => {
  it('issues a short-lived room-scoped TarnMedia token', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_CONTROL_SECRET = 'test-control-secret-that-is-long-enough-for-auth'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    process.env.NODE_ENV = 'test'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: 'session-1',
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    const session = createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null })
    const payload = jwt.verify(session.token, process.env.TARNMEDIA_JWT_SECRET, {
      algorithms: ['HS256'], audience: 'tarnmedia', issuer: 'tarnveil-server',
    }) as jwt.JwtPayload

    expect(session.backend).toBe('tarnmedia')
    expect(payload.room).toBe('room-1')
    expect(payload.sub).toBe('user-1')
    expect(payload.participantId).toMatch(/^user-1__/)
    expect(payload.sessionVersion).toBe(0)
    expect(payload.sessionId).toBe('session-1')
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(300)
  })

  it('issues expiring coturn REST credentials without exposing the shared secret', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_CONTROL_SECRET = 'test-control-secret-that-is-long-enough-for-auth'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    process.env.TARNMEDIA_TURN_URLS = 'turn:127.0.0.1:3478?transport=udp,turn:127.0.0.1:3478?transport=tcp'
    process.env.TARNMEDIA_TURN_SECRET = 'turn-secret-that-is-long-enough-for-tests'
    process.env.NODE_ENV = 'test'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: 'session-1',
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    const session = createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null })
    expect(session.iceServers).toHaveLength(1)
    expect(session.iceServers[0].username).toMatch(/^\d+:user-1:0:session-1$/)
    const expiresAt = Number(session.iceServers[0].username?.split(':')[0])
    expect(expiresAt * 1000 - Date.now()).toBeLessThanOrEqual(5 * 60 * 1000)
    expect(session.iceServers[0].credential).not.toContain(process.env.TARNMEDIA_TURN_SECRET)
  })

  it('does not issue an SFU token without a device session', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_CONTROL_SECRET = 'test-control-secret-that-is-long-enough-for-auth'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    process.env.NODE_ENV = 'test'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: null,
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    expect(() => createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null }))
      .toThrow(/сессии устройства/)
  })

  it('does not issue an SFU token without the required control-plane secret', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: 'session-1',
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    expect(() => createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null }))
      .toThrow(/TARNMEDIA_CONTROL_SECRET/)
  })

  it('keeps STUN and TURN apart: credentials go only to TURN', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_CONTROL_SECRET = 'test-control-secret-that-is-long-enough-for-auth'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    process.env.TARNMEDIA_TURN_URLS = 'stun:tarnveil.ru:3478,turn:tarnveil.ru:3478?transport=udp,turns:tarnveil.ru:5349?transport=tcp'
    process.env.TARNMEDIA_TURN_SECRET = 'turn-secret-that-is-long-enough-for-tests'
    process.env.NODE_ENV = 'test'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: 'session-1',
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    const session = createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null })
    expect(session.iceServers).toHaveLength(2)
    expect(session.iceServers[0].urls).toEqual([
      'turn:tarnveil.ru:3478?transport=udp',
      'turns:tarnveil.ru:5349?transport=tcp',
    ])
    expect(session.iceServers[0].username).toMatch(/^\d+:user-1:0:session-1$/)
    // STUN только спрашивает публичный адрес: логинить его нечем.
    expect(session.iceServers[1].urls).toEqual(['stun:tarnveil.ru:3478'])
    expect(session.iceServers[1].username).toBeUndefined()
    expect(session.iceServers[1].credential).toBeUndefined()
  })

  it('needs no shared secret when only STUN is configured', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_CONTROL_SECRET = 'test-control-secret-that-is-long-enough-for-auth'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    process.env.TARNMEDIA_TURN_URLS = 'stun:tarnveil.ru:3478'
    delete process.env.TARNMEDIA_TURN_SECRET
    process.env.NODE_ENV = 'test'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: 'session-1',
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    const session = createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null })
    expect(session.iceServers).toEqual([{ urls: ['stun:tarnveil.ru:3478'] }])
  })
})

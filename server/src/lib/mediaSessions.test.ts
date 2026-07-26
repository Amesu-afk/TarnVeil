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
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: null,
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
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: null,
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    const session = createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null })
    expect(session.iceServers).toHaveLength(1)
    expect(session.iceServers[0].username).toMatch(/^\d+:user-1$/)
    expect(session.iceServers[0].credential).not.toContain(process.env.TARNMEDIA_TURN_SECRET)
  })

  it('does not issue an SFU token without the required control-plane secret', () => {
    process.env.TARNMEDIA_JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256'
    process.env.TARNMEDIA_PUBLIC_URL = 'ws://127.0.0.1:8088/v1/ws'
    const user: ActiveUser = {
      userId: 'user-1', username: 'alice', isGlobalAdmin: false, sessionVersion: 0, mustChangePassword: false, sessionId: null,
      bannedAt: null, bannedUntil: null, bannedReason: null,
    }
    expect(() => createTarnMediaSession('room-1', user, { displayName: 'Alice', avatarUrl: null }))
      .toThrow(/TARNMEDIA_CONTROL_SECRET/)
  })
})

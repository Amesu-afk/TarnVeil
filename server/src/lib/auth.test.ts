import { afterEach, describe, expect, it } from 'vitest'
import bcrypt from 'bcryptjs'
import { bearerAccountRateKey, hashPassword, isAdmin, issueMediaToken, passwordNeedsRehash, signToken, usernameRateKey, verifyMediaToken, verifyPassword } from './auth'

const originalAdminUsers = process.env.ADMIN_USERS

afterEach(() => {
  if (originalAdminUsers === undefined) delete process.env.ADMIN_USERS
  else process.env.ADMIN_USERS = originalAdminUsers
})

describe('global administrator role', () => {
  it('does not use the legacy username environment variable at runtime', () => {
    process.env.ADMIN_USERS = 'legacy-admin'
    expect(isAdmin({ isGlobalAdmin: false })).toBe(false)
    expect(isAdmin({ isGlobalAdmin: true })).toBe(true)
  })
})

describe('session-scoped media tokens', () => {
  it('issues v2 token bound to user, version and session', () => {
    const token = issueMediaToken('user-1', 3, 'session-1')
    expect(token).toBeTruthy()
    expect(verifyMediaToken(token!)).toEqual({ userId: 'user-1', sessionVersion: 3, sessionId: 'session-1' })
  })

  it('does not issue a media token without a session', () => {
    expect(issueMediaToken('user-1', 3, null)).toBeNull()
  })

  it('rejects legacy unsigned-shape and tampered tokens', () => {
    expect(verifyMediaToken('user-1.3.9999999999.signature')).toBeNull()
    const token = issueMediaToken('user-1', 3, 'session-1')!
    expect(verifyMediaToken(token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a'))).toBeNull()
  })
})

describe('per-account rate limit keys', () => {
  it('username key is shared across IPs and normalized', () => {
    const a = usernameRateKey({ ip: '203.0.113.1', body: { username: 'Alice' } })
    const b = usernameRateKey({ ip: '198.51.100.9', body: { username: '  alice ' } })
    expect(a).toBe('login:alice')
    expect(b).toBe(a)
  })

  it('username key falls back to IP without a username', () => {
    expect(usernameRateKey({ ip: '203.0.113.1', body: {} })).toBe('ip:203.0.113.1')
    expect(usernameRateKey({ ip: '203.0.113.1' })).toBe('ip:203.0.113.1')
  })

  it('username key is capped at the maximum valid login length', () => {
    const key = usernameRateKey({ ip: '203.0.113.1', body: { username: 'a'.repeat(100_000) } })
    expect(key).toBe(`login:${'a'.repeat(20)}`)
    expect(key.length).toBeLessThan(64)
  })

  it('bearer key is keyed by the token account across IPs', () => {
    const token = signToken({ userId: 'user-1', username: 'alice', sessionVersion: 1, sid: 'session-1' })
    const a = bearerAccountRateKey({ ip: '203.0.113.1', headers: { authorization: `Bearer ${token}` } })
    const b = bearerAccountRateKey({ ip: '198.51.100.9', headers: { authorization: `Bearer ${token}` } })
    expect(a).toBe('account:user-1')
    expect(b).toBe(a)
  })

  it('bearer key falls back to IP for missing or garbage tokens', () => {
    expect(bearerAccountRateKey({ ip: '203.0.113.1', headers: {} })).toBe('ip:203.0.113.1')
    expect(bearerAccountRateKey({ ip: '203.0.113.1', headers: { authorization: 'Bearer not-a-token' } })).toBe('ip:203.0.113.1')
  })

  it('bearer key ignores a forged token and falls back to IP', () => {
    const payload = Buffer.from(JSON.stringify({ userId: 'victim-1' })).toString('base64url')
    const forged = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${payload}.forged-signature`
    expect(bearerAccountRateKey({ ip: '203.0.113.1', headers: { authorization: `Bearer ${forged}` } })).toBe('ip:203.0.113.1')
  })
})

describe('password hashing', () => {
  it('hashes with scrypt and verifies the password', async () => {
    const hash = await hashPassword('correct horse battery staple')
    expect(hash.startsWith('scrypt$')).toBe(true)
    expect(passwordNeedsRehash(hash)).toBe(false)
    await expect(verifyPassword('correct horse battery staple', hash)).resolves.toBe(true)
    await expect(verifyPassword('wrong password', hash)).resolves.toBe(false)
  })

  it('rejects oversized presented passwords before hashing', async () => {
    const hash = await hashPassword('correct horse battery staple')
    await expect(verifyPassword('x'.repeat(5000), hash)).resolves.toBe(false)
  })

  // Старые аккаунты не должны потерять вход после перехода: bcrypt-хэши проверяются
  // тем же verifyPassword и помечаются к пересчёту при следующем входе.
  it('still verifies legacy bcrypt hashes and marks them for rehash', async () => {
    const legacy = await bcrypt.hash('old-password', 4)
    expect(passwordNeedsRehash(legacy)).toBe(true)
    await expect(verifyPassword('old-password', legacy)).resolves.toBe(true)
    await expect(verifyPassword('other-password', legacy)).resolves.toBe(false)
  })

  it('rejects a tampered or oversized scrypt header instead of hanging', async () => {
    await expect(verifyPassword('x', 'scrypt$1073741824$8$1$c2FsdA==$a2V5')).resolves.toBe(false)
    await expect(verifyPassword('x', 'scrypt$16384$8$1$bad')).resolves.toBe(false)
    await expect(verifyPassword('x', 'not-a-hash')).resolves.toBe(false)
  })
})

import { afterEach, describe, expect, it } from 'vitest'
import bcrypt from 'bcryptjs'
import { hashPassword, isAdmin, issueMediaToken, passwordNeedsRehash, verifyMediaToken, verifyPassword } from './auth'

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

describe('password hashing', () => {
  it('hashes with scrypt and verifies the password', async () => {
    const hash = await hashPassword('correct horse battery staple')
    expect(hash.startsWith('scrypt$')).toBe(true)
    expect(passwordNeedsRehash(hash)).toBe(false)
    await expect(verifyPassword('correct horse battery staple', hash)).resolves.toBe(true)
    await expect(verifyPassword('wrong password', hash)).resolves.toBe(false)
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

import { afterEach, describe, expect, it } from 'vitest'
import { isAdmin } from './auth'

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

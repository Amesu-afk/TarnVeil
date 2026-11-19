import { beforeEach, describe, expect, it } from 'vitest'
import { HANDSHAKE_LIMIT, resetHandshakeLimits, takeHandshakeToken } from './handshakeRateLimit'

describe('takeHandshakeToken', () => {
  beforeEach(resetHandshakeLimits)

  it('allows a burst and then refuses the same IP', () => {
    const now = 1_000_000
    for (let i = 0; i < HANDSHAKE_LIMIT.BURST; i += 1) {
      expect(takeHandshakeToken('1.2.3.4', now).allowed).toBe(true)
    }
    const denied = takeHandshakeToken('1.2.3.4', now)
    expect(denied.allowed).toBe(false)
    expect(denied.retryAfterMs).toBeGreaterThan(0)
    // Другой IP не страдает от чужого шторма.
    expect(takeHandshakeToken('5.6.7.8', now).allowed).toBe(true)
  })

  it('refills continuously instead of doubling at a window boundary', () => {
    const now = 2_000_000
    for (let i = 0; i < HANDSHAKE_LIMIT.BURST; i += 1) takeHandshakeToken('ip', now)
    expect(takeHandshakeToken('ip', now).allowed).toBe(false)
    expect(takeHandshakeToken('ip', now + 1000).allowed).toBe(true)
    expect(takeHandshakeToken('ip', now + 1000).allowed).toBe(false)
  })
})

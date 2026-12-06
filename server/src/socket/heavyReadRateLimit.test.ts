import { beforeEach, describe, expect, it } from 'vitest'
import { resetHeavyReadLimits, takeHeavyReadToken } from './heavyReadRateLimit'

describe('лимит тяжёлых чтений', () => {
  beforeEach(() => resetHeavyReadLimits())

  it('call_list: burst из пяти вызовов, дальше — по одному в секунду', () => {
    const t0 = 1_000_000
    for (let i = 0; i < 5; i++) {
      expect(takeHeavyReadToken('call_list', 'user-1', t0)).toBe(true)
    }
    expect(takeHeavyReadToken('call_list', 'user-1', t0)).toBe(false)
    expect(takeHeavyReadToken('call_list', 'user-1', t0 + 999)).toBe(false)
    expect(takeHeavyReadToken('call_list', 'user-1', t0 + 1000)).toBe(true)
  })

  it('ведра разных событий и пользователей не пересекаются', () => {
    const t0 = 2_000_000
    for (let i = 0; i < 5; i++) takeHeavyReadToken('call_list', 'user-1', t0)
    expect(takeHeavyReadToken('call_list', 'user-1', t0)).toBe(false)
    // Typing у того же пользователя — отдельное ведро, и чужой аккаунт не тронут.
    expect(takeHeavyReadToken('dm_typing', 'user-1', t0)).toBe(true)
    expect(takeHeavyReadToken('call_list', 'user-2', t0)).toBe(true)
  })

  it('typing: burst из двадцати при пополнении пять в секунду', () => {
    const t0 = 3_000_000
    for (let i = 0; i < 20; i++) {
      expect(takeHeavyReadToken('dm_typing', 'user-1', t0)).toBe(true)
    }
    expect(takeHeavyReadToken('dm_typing', 'user-1', t0)).toBe(false)
    expect(takeHeavyReadToken('dm_typing', 'user-1', t0 + 200)).toBe(true)
  })

  it('события вне списка лимитом не тронуты', () => {
    for (let i = 0; i < 50; i++) {
      expect(takeHeavyReadToken('app_state', 'user-1', 4_000_000)).toBe(true)
    }
  })
})

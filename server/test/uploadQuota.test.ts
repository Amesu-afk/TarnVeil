import { describe, expect, it } from 'vitest'
import { RollingByteQuota } from '../src/lib/rollingByteQuota'

describe('RollingByteQuota', () => {
  it('считает байты в скользящем окне и освобождает место точно на границе', () => {
    const quota = new RollingByteQuota(100, 1000)
    const first = quota.reserve('user', 60, 0)
    const second = quota.reserve('user', 40, 100)

    expect(first).toMatchObject({ ok: true, remainingBytes: 40 })
    expect(second).toMatchObject({ ok: true, remainingBytes: 0 })
    expect(quota.usage('user', 999)).toEqual({ usedBytes: 100, remainingBytes: 0, retryAfterMs: 1 })

    // Первая reservation истекла, вторая ещё живёт до t=1100.
    expect(quota.reserve('user', 60, 1000)).toMatchObject({ ok: true, remainingBytes: 0 })
    expect(quota.usage('user', 1000).usedBytes).toBe(100)
    expect(quota.reserve('user', 1, 1100)).toMatchObject({ ok: true, remainingBytes: 39 })
  })

  it('атомарно отклоняет лишние reservation при параллельном расходе', () => {
    const quota = new RollingByteQuota(100, 1000)
    const results = Array.from({ length: 11 }, () => quota.reserve('user', 10, 0))

    expect(results.filter((result) => result.ok)).toHaveLength(10)
    expect(results.filter((result) => !result.ok)).toHaveLength(1)
    expect(results.at(-1)).toMatchObject({ ok: false, remainingBytes: 0, retryAfterMs: 1000 })
    expect(quota.usage('user', 0).usedBytes).toBe(100)
  })

  it('release возвращает байты и безопасно вызывается повторно', () => {
    const quota = new RollingByteQuota(100, 1000)
    const held = quota.reserve('user', 70, 0)
    expect(held.ok).toBe(true)
    if (!held.ok) return

    expect(quota.reserve('user', 31, 0)).toMatchObject({ ok: false, remainingBytes: 30 })
    held.release()
    held.release()
    expect(quota.reserve('user', 100, 0)).toMatchObject({ ok: true, remainingBytes: 0 })
  })

  it('ведёт независимые остатки для разных пользователей', () => {
    const quota = new RollingByteQuota(100, 1000)
    expect(quota.reserve('one', 100, 0).ok).toBe(true)
    expect(quota.reserve('two', 100, 0)).toMatchObject({ ok: true, remainingBytes: 0 })
  })

  it('не оставляет состояние после истечения последней записи', () => {
    const quota = new RollingByteQuota(100, 1000)
    const held = quota.reserve('user', 1, 0)
    expect(held.ok).toBe(true)
    expect(quota.usage('user', 1001)).toEqual({ usedBytes: 0, remainingBytes: 100, retryAfterMs: 0 })
    if (held.ok) held.release()
    expect(quota.reserve('user', 100, 1001).ok).toBe(true)
  })

  it('отклоняет один chunk больше всей квоты', () => {
    const quota = new RollingByteQuota(100, 1000)
    expect(quota.reserve('user', 101, 0)).toEqual({
      ok: false,
      remainingBytes: 100,
      retryAfterMs: 1000
    })
  })
})

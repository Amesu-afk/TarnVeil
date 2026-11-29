// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('public marketing conversions', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.stubGlobal('window', { location: new URL('https://tarnveil.ru/'), setTimeout, clearTimeout })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(window, 'ym')
    document.head.innerHTML = ''
  })
  it('waits for delivery before private UI can be rendered and stops after destruct', async () => {
    const { startMetrika, finishMarketingConversion, stopMetrika, reachMarketingGoal } = await import('./metrics')
    const calls: unknown[][] = []
    let delivered: (() => void) | undefined
    Object.assign(window, { ym: (...args: unknown[]) => { calls.push(args); if (args[1] === 'reachGoal') delivered = args[4] as () => void } })
    startMetrika()
    let finished = false
    const pending = finishMarketingConversion('guest_succeeded').then(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    expect(calls.at(-1)?.slice(0, 4)).toEqual([110766970, 'reachGoal', 'guest_succeeded', undefined])
    delivered!()
    await pending
    stopMetrika()
    reachMarketingGoal('guest_started')
    expect(calls.at(-1)).toEqual([110766970, 'destruct'])
  })
  it('does not load analytics on a QR-login URL carrying a bearer secret', async () => {
    vi.stubGlobal('window', { location: new URL('https://tarnveil.ru/#/qr?id=ticket&s=super-secret'), setTimeout, clearTimeout })
    const ym = vi.fn()
    Object.assign(window, { ym })
    const { startMetrika } = await import('./metrics')
    startMetrika()
    expect(ym).not.toHaveBeenCalled()
    expect(document.querySelector('script[data-metrika]')).toBeNull()
  })
  it('removes fragments and credential-like query parameters from the analytics URL', async () => {
    vi.stubGlobal('window', { location: new URL('https://tarnveil.ru/?token=secret#/public'), setTimeout, clearTimeout })
    const ym = vi.fn()
    Object.assign(window, { ym })
    const { startMetrika } = await import('./metrics')
    startMetrika()
    expect(ym.mock.calls[0]?.[2]).toMatchObject({ url: 'https://tarnveil.ru/' })
  })
  it('does not block authentication if analytics is blocked', async () => {
    const { startMetrika, finishMarketingConversion } = await import('./metrics')
    startMetrika()
    const pending = finishMarketingConversion('registration_succeeded')
    await vi.advanceTimersByTimeAsync(600)
    await expect(pending).resolves.toBeUndefined()
  })
  it('does not start again after private content has been rendered', async () => {
    const { startMetrika, stopMetrika } = await import('./metrics')
    const ym = vi.fn()
    Object.assign(window, { ym })
    stopMetrika()
    startMetrika()
    expect(ym).not.toHaveBeenCalled()
    expect(document.querySelector('script[data-metrika]')).toBeNull()
  })
})

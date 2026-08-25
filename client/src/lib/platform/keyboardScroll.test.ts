/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pinChatToBottomDuringLayout } from './keyboardScroll'

describe('pinChatToBottomDuringLayout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => window.setTimeout(callback, 0))
    vi.stubGlobal('cancelAnimationFrame', (frame: number) => window.clearTimeout(frame))
  })

  afterEach(() => {
    document.body.replaceChildren()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps a newly opened chat at the bottom when a link preview appears later', async () => {
    const list = document.createElement('div')
    let contentHeight = 1_000
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => contentHeight })
    document.body.append(list)

    pinChatToBottomDuringLayout(list, 5_000)
    expect(list.scrollTop).toBe(1_000)

    await vi.advanceTimersByTimeAsync(2_000)
    contentHeight = 1_600
    list.append(document.createElement('article'))
    await Promise.resolve()

    expect(list.scrollTop).toBe(1_600)
  })

  it('stops pinning as soon as the user starts scrolling the history', async () => {
    const list = document.createElement('div')
    let contentHeight = 1_000
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => contentHeight })
    document.body.append(list)

    pinChatToBottomDuringLayout(list, 5_000)
    list.dispatchEvent(new WheelEvent('wheel'))
    list.scrollTop = 700

    await vi.advanceTimersByTimeAsync(2_000)
    contentHeight = 1_600
    list.append(document.createElement('article'))
    await Promise.resolve()

    expect(list.scrollTop).toBe(700)
  })
})

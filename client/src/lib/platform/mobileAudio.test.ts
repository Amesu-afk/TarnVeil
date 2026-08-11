import { describe, expect, it } from 'vitest'
import { isMobileBrowser } from './mobileAudio'

describe('isMobileBrowser', () => {
  it('detects Android and iPhone browsers', () => {
    expect(isMobileBrowser({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' })).toBe(true)
    expect(isMobileBrowser({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X)' })).toBe(true)
  })

  it('uses User-Agent Client Hints when available', () => {
    expect(isMobileBrowser({ userAgent: 'Mozilla/5.0', userAgentDataMobile: true })).toBe(true)
  })

  it('detects iPadOS desktop mode without treating Windows touchscreens as mobile', () => {
    expect(isMobileBrowser({ platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true)
    expect(isMobileBrowser({ platform: 'Win32', maxTouchPoints: 10 })).toBe(false)
  })

  it('keeps desktop browsers on the configurable audio path', () => {
    expect(isMobileBrowser({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      userAgentDataMobile: false,
      platform: 'Win32',
      maxTouchPoints: 0,
    })).toBe(false)
  })
})

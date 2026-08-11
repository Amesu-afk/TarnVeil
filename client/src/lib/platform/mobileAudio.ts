import { Capacitor } from '@capacitor/core'

export interface MobileBrowserSignals {
  userAgent?: string
  userAgentDataMobile?: boolean
  platform?: string
  maxTouchPoints?: number
}

/**
 * Detects phone/tablet browsers, including iPadOS when Safari requests the
 * desktop site and reports itself as Macintosh.
 */
export function isMobileBrowser(signals: MobileBrowserSignals): boolean {
  if (signals.userAgentDataMobile === true) return true
  if (/Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i.test(signals.userAgent ?? '')) return true
  return signals.platform === 'MacIntel' && (signals.maxTouchPoints ?? 0) > 1
}

/**
 * Mobile calls stay on the direct MediaStreamTrack path. Custom Web Audio
 * filters are deliberately desktop-only so system AEC/NS/AGC remain intact.
 */
export function isMobileAudioPath(): boolean {
  const capacitorPlatform = Capacitor.getPlatform()
  if (capacitorPlatform === 'android' || capacitorPlatform === 'ios') return true
  if (typeof navigator === 'undefined') return false

  const nav = navigator as Navigator & {
    userAgentData?: { mobile?: boolean }
  }
  return isMobileBrowser({
    userAgent: nav.userAgent,
    userAgentDataMobile: nav.userAgentData?.mobile,
    platform: nav.platform,
    maxTouchPoints: nav.maxTouchPoints,
  })
}

export type ScreenShareResolution = 720 | 1080 | 1440
export type ScreenShareFrameRate = 30 | 60

export interface ScreenShareSettings {
  resolution: ScreenShareResolution
  frameRate: ScreenShareFrameRate
  audio: boolean
}

export const DEFAULT_SCREEN_SHARE_SETTINGS: ScreenShareSettings = {
  resolution: 1080,
  frameRate: 30,
  audio: true,
}

export const SCREEN_SHARE_STORAGE_KEY = 'screenShareSettings'

export function normalizeScreenShareSettings(value: unknown): ScreenShareSettings {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return {
    resolution: input.resolution === 720 || input.resolution === 1440 ? input.resolution : 1080,
    frameRate: input.frameRate === 60 ? 60 : 30,
    audio: typeof input.audio === 'boolean' ? input.audio : true,
  }
}

export function readScreenShareSettings(): ScreenShareSettings {
  try {
    return normalizeScreenShareSettings(JSON.parse(localStorage.getItem(SCREEN_SHARE_STORAGE_KEY) || 'null'))
  } catch {
    return { ...DEFAULT_SCREEN_SHARE_SETTINGS }
  }
}

export function screenShareVideoConstraints(settings: ScreenShareSettings): MediaTrackConstraints {
  const width = settings.resolution === 720 ? 1280 : settings.resolution === 1440 ? 2560 : 1920
  return {
    width: { ideal: width, max: width },
    height: { ideal: settings.resolution, max: settings.resolution },
    frameRate: { ideal: settings.frameRate, max: settings.frameRate },
  }
}

// Starting budgets for these profiles, not a promise of sustained bitrate/FPS.
// The browser can send less when the picture is static or the connection is slow.
export function screenShareMaxBitrate(settings: ScreenShareSettings): number {
  const budgets = {
    720: { 30: 3_000_000, 60: 5_000_000 },
    1080: { 30: 6_000_000, 60: 10_000_000 },
    1440: { 30: 10_000_000, 60: 16_000_000 },
  }
  return budgets[settings.resolution][settings.frameRate]
}

import { describe, expect, it } from 'vitest'
import {
  ANDROID_APK_DOWNLOAD_URL,
  WINDOWS_SETUP_DOWNLOAD_URL,
  WINDOWS_SETUP_MIRROR_URL,
  parseUpdateDownloadUrl,
} from './updateSource'

describe('GitHub release download policy', () => {
  it('accepts version-specific packages from our GitHub release', () => {
    for (const file of ['tarnveil.apk', 'tarnveil-setup.exe', 'tarnveil-tauri-setup.exe', 'tarnveil-portable.exe']) {
      const url = `https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/${file}`
      expect(parseUpdateDownloadUrl(url)).toBe(url)
    }
  })
  it.each([
    'https://github.com/other/TarnVeil/releases/download/v4.0.2/tarnveil.apk',
    'https://github.com/Amesu-afk/TarnVeil/releases/latest/download/tarnveil.apk',
    'https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.exe',
    'https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil-setup.apk',
    'https://user:password@tarnveil.ru/download/tarnveil.apk',
    'http://tarnveil.ru/download/tarnveil.apk',
    'https://tarnveil.ru:444/download/tarnveil.apk',
    'https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk#other',
    'https://release-assets.githubusercontent.com/github-production-release-asset/1280308208/abcd?token=temporary',
  ])('rejects an untrusted manifest URL: %s', url => expect(parseUpdateDownloadUrl(url)).toBeNull())
  it('keeps the legacy download path valid during migration', () => {
    expect(parseUpdateDownloadUrl('/download/tarnveil.apk')).toBe('https://tarnveil.ru/download/tarnveil.apk')
  })
  it('points the primary download buttons at the official GitHub release', () => {
    expect(WINDOWS_SETUP_DOWNLOAD_URL).toBe('https://github.com/Amesu-afk/TarnVeil/releases/latest/download/tarnveil-tauri-setup.exe')
    expect(ANDROID_APK_DOWNLOAD_URL).toBe('https://github.com/Amesu-afk/TarnVeil/releases/latest/download/tarnveil.apk')
  })
  it('keeps the tarnveil.ru mirror reachable for manual downloads', () => {
    expect(WINDOWS_SETUP_MIRROR_URL).toBe('https://tarnveil.ru/download/tarnveil-tauri-setup.exe')
    expect(parseUpdateDownloadUrl(WINDOWS_SETUP_MIRROR_URL)).toBe(WINDOWS_SETUP_MIRROR_URL)
  })
})

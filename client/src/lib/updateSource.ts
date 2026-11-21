import source from '../../update-source.json'

// Кнопки «Скачать» ведут на GitHub Releases официального репозитория: домен
// с репутацией, публичная история релизов и SHA256SUMS. tarnveil.ru остаётся
// зеркалом для ручной загрузки и легаси-клиентов, чей валидатор старых версий
// принимает обновления только оттуда.
export const WINDOWS_SETUP_DOWNLOAD_URL =
  `https://${source.releaseHost}/${source.repository}/releases/latest/download/tarnveil-tauri-setup.exe`
export const ANDROID_APK_DOWNLOAD_URL =
  `https://${source.releaseHost}/${source.repository}/releases/latest/download/tarnveil.apk`
export const WINDOWS_SETUP_MIRROR_URL = `https://${source.legacyHost}/download/tarnveil-tauri-setup.exe`

export function parseUpdateDownloadUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value, `https://${source.legacyHost}`)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')) return null
    if (url.hostname === source.legacyHost) return url.href
    const prefix = `/${source.repository}/releases/download/`
    if (url.hostname !== source.releaseHost || url.search || !url.pathname.startsWith(prefix)) return null
    if (!/^v\d+\.\d+\.\d+\/(?:tarnveil\.apk|tarnveil-(?:setup|portable|tauri-setup)\.exe)$/.test(url.pathname.slice(prefix.length))) return null
    return url.href
  } catch { return null }
}

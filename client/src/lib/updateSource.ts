import source from '../../update-source.json'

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

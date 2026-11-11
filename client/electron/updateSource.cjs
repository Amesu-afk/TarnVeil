const source = require('../update-source.json')

const ASSETS = new Set([
  'desktop-release.json', 'desktop-release.json.sig', 'android-release.json',
  'tauri-updater.json', 'tarnveil-setup.exe', 'tarnveil-portable.exe',
  'tarnveil-tauri-setup.exe', 'tarnveil-tauri-setup.exe.sig', 'tarnveil.apk',
])

function releaseAssetUrl(name, version) {
  if (!ASSETS.has(name)) throw new Error('Unknown release asset')
  if (version !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid release version')
  const path = version ? `download/v${version}` : 'latest/download'
  return `https://${source.releaseHost}/${source.repository}/releases/${path}/${name}`
}

function requireTrustedUpdateUrl(value, allowAssetHost = false) {
  let url
  try { url = value instanceof URL ? value : new URL(String(value)) } catch { throw new Error('Invalid update URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443')) {
    throw new Error('Untrusted update URL')
  }
  if (url.hostname === source.legacyHost) return url
  if (url.hostname === source.releaseHost && !url.search) {
    const prefix = `/${source.repository}/releases/`
    const suffix = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : ''
    const match = /^(?:latest\/download|download\/v\d+\.\d+\.\d+)\/([^/]+)$/.exec(suffix)
    if (match && ASSETS.has(match[1])) return url
  }
  // CDN links are accepted only while following a validated release URL. Their
  // path is pinned to our repository ID, not all GitHub user content.
  if (allowAssetHost && url.hostname === source.assetHost
    && new RegExp(`^/github-production-release-asset/${source.repositoryId}/[a-f0-9-]+$`).test(url.pathname)) return url
  throw new Error('Updates must come from the TarnVeil release repository')
}

module.exports = { source, releaseAssetUrl, requireTrustedUpdateUrl }

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { releaseAssetUrl, source } = require('../electron/updateSource.cjs')
const { verifyTauriSignature } = require('../electron/minisign.cjs')

function verifyRelease(directory, verifySignature = verifyTauriSignature) {
  const read = name => fs.readFileSync(path.join(directory, name))
  const plan = JSON.parse(read('release-plan.json'))
  if (!/^\d+\.\d+\.\d+$/.test(plan.version) || plan.repository !== source.repository || plan.tag !== `v${plan.version}`) throw new Error('Invalid release plan')
  const files = new Set([
    'tarnveil-setup.exe', 'tarnveil-portable.exe', 'tarnveil-tauri-setup.exe', 'tarnveil.apk',
    'tarnveil-tauri-setup.exe.sig', 'desktop-release.json', 'desktop-release.json.sig',
    'android-release.json', 'tauri-updater.json', 'SHA256SUMS.txt',
  ])
  if (!Array.isArray(plan.assets) || plan.assets.length !== files.size || new Set(plan.assets).size !== files.size
    || plan.assets.some(name => !files.has(name))) throw new Error('Release asset list is incomplete or contains unexpected files')
  for (const name of files) if (!fs.statSync(path.join(directory, name)).isFile() || read(name).length === 0) throw new Error(`Missing asset: ${name}`)
  for (const prefix of ['', 'legacy-site/']) {
    const desktopBytes = read(`${prefix}desktop-release.json`)
    if (!verifySignature(desktopBytes, read(`${prefix}desktop-release.json.sig`))) throw new Error(`Invalid desktop signature: ${prefix}`)
    const desktop = JSON.parse(desktopBytes), android = JSON.parse(read(`${prefix}android-release.json`)), tauri = JSON.parse(read(`${prefix}tauri-updater.json`))
    if (desktop.version !== plan.version || android.versionName !== plan.version || tauri.version !== plan.version) throw new Error('Mixed release versions')
    const expected = {
      'tarnveil-setup.exe': [desktop.downloadUrl, desktop.sha256],
      'tarnveil-portable.exe': [desktop.portable?.downloadUrl, desktop.portable?.sha256],
      'tarnveil-tauri-setup.exe': [desktop.tauri?.downloadUrl, desktop.tauri?.sha256],
      'tarnveil.apk': [android.downloadUrl, android.sha256],
    }
    for (const [name, [url, sha256]] of Object.entries(expected)) {
      const bytes = read(name)
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`Checksum mismatch: ${name}`)
      const expectedUrl = prefix ? `https://${source.legacyHost}/download/${name}` : releaseAssetUrl(name, plan.version)
      if (url !== expectedUrl) throw new Error(`Unexpected release URL: ${name}`)
      if (!prefix && !read('SHA256SUMS.txt').toString('utf8').split('\n').includes(`${sha256}  ${name}`)) throw new Error(`Missing checksum: ${name}`)
    }
    const update = tauri.platforms?.['windows-x86_64']
    if (update?.url !== desktop.tauri.downloadUrl || update.signature !== read('tarnveil-tauri-setup.exe.sig').toString('utf8').trim()
      || !verifySignature(read('tarnveil-tauri-setup.exe'), update.signature)) throw new Error('Invalid Tauri updater')
  }
  return plan
}

if (require.main === module) {
  try {
    const plan = verifyRelease(path.resolve(process.argv[2]))
    console.log(`Verified ${plan.assets.length} release assets and legacy transition manifests for ${plan.tag}`)
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
module.exports = { verifyRelease }

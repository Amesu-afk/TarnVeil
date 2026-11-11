const { createHash } = require('node:crypto')
const { existsSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { source } = require('../electron/updateSource.cjs')

const root = join(__dirname, '..')
const manifestPath = join(root, 'public', 'android-release.json')
const apkPath = process.argv[2]
  ? resolve(process.cwd(), process.argv[2])
  : join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')

if (!existsSync(apkPath)) throw new Error(`Signed release APK was not found: ${apkPath}`)
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
if (!Number.isInteger(manifest.versionCode) || manifest.versionCode < 1 || typeof manifest.versionName !== 'string') {
  throw new Error('android-release.json has no valid versionCode/versionName')
}

manifest.sha256 = createHash('sha256').update(readFileSync(apkPath)).digest('hex')
manifest.downloadUrl = `https://${source.legacyHost}/download/tarnveil.apk`
manifest.updateSource = source.repository
manifest.publishedAt = process.env.RELEASE_PUBLISHED_AT || new Date().toISOString().slice(0, 10)
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`android-release.json: SHA-256 updated for ${manifest.versionName} (${manifest.versionCode})`)

// Пересчёт SHA-256 свежесобранных Windows-сборок и запись в public/desktop-release.json.
// Запускается автоматически в конце `npm run dist:win` и `npm run dist:tauri` — манифест
// обязан совпадать с exe, которые уйдут на /download/ (по нему и сайт показывает хэш,
// и Tauri-апдейтер сверяет скачанное). Манифест один на все Windows-сборки, поэтому
// пишется он только когда ВСЕ артефакты текущей версии уже собраны: иначе
// desktop-release.json объявил бы новую версию со старыми хэшами. Собирая Electron и Tauri
// по отдельности, ожидайте падения на первой из двух сборок — артефакты при этом уже
// готовы, и вторая сборка допишет манифест целиком.
const { createHash } = require('node:crypto')
const { readFileSync, writeFileSync, statSync, existsSync } = require('node:fs')
const { join } = require('node:path')
const { source } = require('../electron/updateSource.cjs')

const root = join(__dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifestPath = join(root, 'public', 'desktop-release.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const updated = []
const missing = []

const describe = (path, downloadUrl) =>
  existsSync(path) ? { downloadUrl, sha256: sha256(path), size: statSync(path).size } : null

const setup = describe(
  join(root, 'release', `TarnVeil-Setup-${version}.exe`),
  `https://${source.legacyHost}/download/tarnveil-setup.exe`
)
if (setup) {
  manifest.sha256 = setup.sha256
  manifest.downloadUrl = setup.downloadUrl
  manifest.size = setup.size
  updated.push('setup')
} else missing.push('setup (electron)')

const portable = describe(
  join(root, 'release', `TarnVeil-${version}-portable.exe`),
  `https://${source.legacyHost}/download/tarnveil-portable.exe`
)
if (portable) {
  manifest.portable = portable
  updated.push('portable')
} else missing.push('portable (electron)')

// Compatibility bridge for Tauri 1.7.6 and older. Starting with 1.7.7 the
// application uses tauri-updater.json and the Ed25519 signature instead.
const tauri = describe(
  join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis', `TarnVeil Tauri Beta_${version}_x64-setup.exe`),
  `https://${source.legacyHost}/download/tarnveil-tauri-setup.exe`
)
if (tauri) {
  manifest.tauri = tauri
  updated.push('tauri compatibility bridge')
} else missing.push('tauri compatibility bridge')

if (missing.length > 0) {
  throw new Error(`Release artifacts are missing: ${missing.join(', ')}`)
}

// desktop-release.json is the *published output* of this build, not a second
// source of version truth. It commonly contains the previous release before a
// new installer exists, so validate artifacts first and then update it here.
manifest.version = version
manifest.updateSource = source.repository
manifest.publishedAt = process.env.RELEASE_PUBLISHED_AT || new Date().toISOString().slice(0, 10)
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
console.log(`desktop-release.json: sha256 обновлены для ${version}: ${updated.join(', ') || 'ничего'}`)

// Пересчёт SHA-256 свежесобранных Windows-сборок и запись в public/desktop-release.json.
// Запускается автоматически в конце `npm run dist:win` и `npm run dist:tauri` — манифест
// обязан совпадать с exe, которые уйдут на /download/ (по нему и сайт показывает хэш,
// и Tauri-апдейтер сверяет скачанное). Отсутствующие артефакты пропускаются с предупреждением:
// скрипт общий для обеих сборок, а собирают их по отдельности.
const { createHash } = require('node:crypto')
const { readFileSync, writeFileSync, statSync, existsSync } = require('node:fs')
const { join } = require('node:path')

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
  'https://tarnveil.ru/download/tarnveil-setup.exe'
)
if (setup) {
  manifest.sha256 = setup.sha256
  manifest.size = setup.size
  updated.push('setup')
} else missing.push('setup (electron)')

const portable = describe(
  join(root, 'release', `TarnVeil-${version}-portable.exe`),
  'https://tarnveil.ru/download/tarnveil-portable.exe'
)
if (portable) {
  manifest.portable = portable
  updated.push('portable')
} else missing.push('portable (electron)')

// Compatibility bridge for Tauri 1.7.6 and older. Starting with 1.7.7 the
// application uses tauri-updater.json and the Ed25519 signature instead.
const tauri = describe(
  join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis', `TarnVeil Tauri Beta_${version}_x64-setup.exe`),
  'https://tarnveil.ru/download/tarnveil-tauri-setup.exe'
)
if (tauri) {
  manifest.tauri = tauri
  updated.push('tauri compatibility bridge')
} else missing.push('tauri compatibility bridge')

if (manifest.version !== version) {
  throw new Error(`desktop-release.json has ${manifest.version}, but Electron package has ${version}`)
}
if (missing.length > 0) {
  throw new Error(`Release artifacts are missing: ${missing.join(', ')}`)
}

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
console.log(`desktop-release.json: sha256 обновлены для ${version}: ${updated.join(', ') || 'ничего'}`)

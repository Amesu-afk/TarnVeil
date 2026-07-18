// Пересчёт SHA-256 свежесобранных Windows-сборок и запись в public/desktop-release.json.
// Запускается автоматически в конце `npm run dist:win` — манифест обязан совпадать
// с exe, которые уйдут на /download/ (иначе «проверка хэша» на сайте будет врать).
const { createHash } = require('node:crypto')
const { readFileSync, writeFileSync, statSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const manifestPath = join(root, 'public', 'desktop-release.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

const setup = join(root, 'release', `TarnVeil-Setup-${version}.exe`)
const portable = join(root, 'release', `TarnVeil-${version}-portable.exe`)

manifest.sha256 = sha256(setup)
manifest.size = statSync(setup).size
manifest.portable = {
  downloadUrl: 'https://tarnveil.ru/download/tarnveil-portable.exe',
  sha256: sha256(portable),
  size: statSync(portable).size,
}
if (manifest.version !== version) {
  console.warn(`ВНИМАНИЕ: в манифесте версия ${manifest.version}, а собрана ${version} — обнови version/notes руками!`)
}

writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
console.log(`desktop-release.json: sha256 обновлены для ${version} (setup ${manifest.size} байт)`)

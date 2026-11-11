const { readFileSync, writeFileSync, readdirSync, statSync } = require('node:fs')
const { join } = require('node:path')
const { source } = require('../electron/updateSource.cjs')

const root = join(__dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const release = JSON.parse(readFileSync(join(root, 'tauri-release.json'), 'utf8'))
const nsisDir = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis')

if (!Array.isArray(release.notes) || release.notes.some((note) => typeof note !== 'string')) {
  throw new Error('tauri-release.json notes must be an array of strings')
}
if (typeof release.pubDate !== 'string' || Number.isNaN(Date.parse(release.pubDate))) {
  throw new Error('tauri-release.json pubDate must be an ISO date')
}

const updateArchive = readdirSync(nsisDir)
  .filter((name) => name.includes(`_${version}_`) && name.endsWith('_x64-setup.exe'))
  .map((name) => join(nsisDir, name))
  .find((path) => statSync(path).isFile())

if (!updateArchive) {
  throw new Error(`Signed Tauri updater installer (*_x64-setup.exe) was not found in ${nsisDir}`)
}

const signaturePath = `${updateArchive}.sig`
const signature = readFileSync(signaturePath, 'utf8').trim()
if (!signature) throw new Error(`Updater signature is empty: ${signaturePath}`)

const manifest = {
  version,
  updateSource: source.repository,
  notes: release.notes.join('\n'),
  pub_date: release.pubDate,
  platforms: {
    'windows-x86_64': {
      signature,
      // The website still serves old clients. GitHub staging rewrites and signs
      // its own metadata separately, without breaking their trusted host.
      url: `https://${source.legacyHost}/download/tarnveil-tauri-setup.exe`,
    },
  },
}

const outputPath = join(root, 'public', 'tauri-updater.json')
writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`tauri-updater.json: ${version}, signed archive ${updateArchive}`)

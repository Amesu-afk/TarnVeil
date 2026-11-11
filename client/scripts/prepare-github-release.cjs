const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { releaseAssetUrl, source } = require('../electron/updateSource.cjs')
const { verifyTauriSignature } = require('../electron/minisign.cjs')

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const json = value => `${JSON.stringify(value, null, 2)}\n`

function releasePlan(root = path.resolve(__dirname, '..'), verifySignature = verifyTauriSignature) {
  const { version } = readJson(path.join(root, 'package.json'))
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Stable release version must be X.Y.Z')
  const desktop = readJson(path.join(root, 'public/desktop-release.json'))
  const android = readJson(path.join(root, 'public/android-release.json'))
  const tauri = readJson(path.join(root, 'public/tauri-updater.json'))
  if (desktop.version !== version || android.versionName !== version || tauri.version !== version) {
    throw new Error('Build and manifest versions differ; rebuild all release packages')
  }
  if ([desktop, android, tauri].some(manifest => manifest.updateSource !== source.repository)) {
    throw new Error('Packages predate the GitHub updater; rebuild desktop and Android with the new release scripts')
  }
  if (!Number.isSafeInteger(android.versionCode) || android.versionCode < 1) throw new Error('Invalid Android versionCode')
  const apkDirectory = path.join(root, 'android/app/build/outputs/apk/direct/release')
  const apkMetadata = readJson(path.join(apkDirectory, 'output-metadata.json'))
  const apk = apkMetadata.elements?.find(element => element.outputFile === 'app-direct-release.apk')
  if (apkMetadata.applicationId !== 'ru.tarnveil.app' || apkMetadata.variantName !== 'directRelease'
    || apk?.versionCode !== android.versionCode || apk?.versionName !== version) {
    throw new Error('The direct APK metadata does not match this release')
  }
  const tauriInstaller = path.join(root, 'src-tauri/target/release/bundle/nsis', `TarnVeil Tauri Beta_${version}_x64-setup.exe`)
  const files = [
    { name: 'tarnveil-setup.exe', file: path.join(root, 'release', `TarnVeil-Setup-${version}.exe`), expected: desktop.sha256 },
    { name: 'tarnveil-portable.exe', file: path.join(root, 'release', `TarnVeil-${version}-portable.exe`), expected: desktop.portable?.sha256 },
    { name: 'tarnveil-tauri-setup.exe', file: tauriInstaller, expected: desktop.tauri?.sha256 },
    { name: 'tarnveil.apk', file: path.join(apkDirectory, 'app-direct-release.apk'), expected: android.sha256 },
  ]
  for (const file of files) {
    const stat = fs.statSync(file.file)
    if (!stat.isFile() || stat.size === 0 || !/^[a-f0-9]{64}$/.test(file.expected ?? '') || hash(file.file) !== file.expected) {
      throw new Error(`Missing or mismatched release artifact: ${file.name}`)
    }
  }
  const signature = fs.readFileSync(`${tauriInstaller}.sig`, 'utf8').trim()
  if (signature !== tauri.platforms?.['windows-x86_64']?.signature
    || !verifySignature(fs.readFileSync(tauriInstaller), signature)) throw new Error('Invalid Tauri installer signature')
  const manifestBytes = fs.readFileSync(path.join(root, 'public/desktop-release.json'))
  if (!verifySignature(manifestBytes, fs.readFileSync(path.join(root, 'public/desktop-release.json.sig')))) {
    throw new Error('Desktop release manifest is not signed; run release:desktop')
  }
  // Preserve byte-identical packages; only their hosting URLs change.
  const githubDesktop = structuredClone(desktop)
  githubDesktop.downloadUrl = releaseAssetUrl('tarnveil-setup.exe', version)
  githubDesktop.portable.downloadUrl = releaseAssetUrl('tarnveil-portable.exe', version)
  githubDesktop.tauri.downloadUrl = releaseAssetUrl('tarnveil-tauri-setup.exe', version)
  const githubAndroid = { ...android, downloadUrl: releaseAssetUrl('tarnveil.apk', version) }
  const githubTauri = structuredClone(tauri)
  githubTauri.platforms['windows-x86_64'].url = releaseAssetUrl('tarnveil-tauri-setup.exe', version)
  const legacyDesktop = structuredClone(githubDesktop)
  legacyDesktop.downloadUrl = `https://${source.legacyHost}/download/tarnveil-setup.exe`
  legacyDesktop.portable.downloadUrl = `https://${source.legacyHost}/download/tarnveil-portable.exe`
  legacyDesktop.tauri.downloadUrl = `https://${source.legacyHost}/download/tarnveil-tauri-setup.exe`
  const legacyTauri = structuredClone(githubTauri)
  legacyTauri.platforms['windows-x86_64'].url = legacyDesktop.tauri.downloadUrl
  return {
    version, repository: source.repository, files, signature,
    github: { 'desktop-release.json': githubDesktop, 'android-release.json': githubAndroid, 'tauri-updater.json': githubTauri },
    legacy: {
      'desktop-release.json': legacyDesktop,
      'android-release.json': { ...githubAndroid, downloadUrl: `https://${source.legacyHost}/download/tarnveil.apk` },
      'tauri-updater.json': legacyTauri,
    },
  }
}

function stageRelease(plan, destination) {
  // A separate directory for every attempt protects previous release packages.
  fs.mkdirSync(destination, { recursive: false })
  const legacy = path.join(destination, 'legacy-site')
  fs.mkdirSync(legacy)
  for (const item of plan.files) fs.copyFileSync(item.file, path.join(destination, item.name), fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(path.join(destination, 'tarnveil-tauri-setup.exe.sig'), plan.signature)
  for (const [name, manifest] of Object.entries(plan.github)) fs.writeFileSync(path.join(destination, name), json(manifest))
  for (const [name, manifest] of Object.entries(plan.legacy)) fs.writeFileSync(path.join(legacy, name), json(manifest))
  fs.writeFileSync(path.join(destination, 'SHA256SUMS.txt'), plan.files.map(item => `${item.expected}  ${item.name}`).join('\n') + '\n')
  const notes = plan.github['desktop-release.json'].notes ?? []
  fs.writeFileSync(path.join(destination, 'RELEASE-NOTES.md'), `TarnVeil ${plan.version}\n\n${notes.map(note => `- ${note}`).join('\n')}\n`)
  fs.writeFileSync(path.join(destination, 'release-plan.json'), json({
    version: plan.version, repository: plan.repository, tag: `v${plan.version}`,
    assets: [
      ...plan.files.map(item => item.name), 'tarnveil-tauri-setup.exe.sig',
      ...Object.keys(plan.github), 'desktop-release.json.sig', 'SHA256SUMS.txt',
    ],
  }))
}

if (require.main === module) {
  try {
    const plan = releasePlan()
    if (!process.argv[2]) console.log(json({ version: plan.version, repository: plan.repository, verified: plan.files.map(file => file.name) }))
    else {
      stageRelease(plan, path.resolve(process.argv[2]))
      console.log(`Prepared ${plan.repository} v${plan.version}; sign both desktop manifests before upload.`)
    }
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}

module.exports = { releasePlan, stageRelease }

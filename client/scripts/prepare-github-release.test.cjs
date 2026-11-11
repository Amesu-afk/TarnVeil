const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { releasePlan, stageRelease } = require('./prepare-github-release.cjs')
const { verifyRelease } = require('./verify-github-release.cjs')
const { verifyTauriSignature } = require('../electron/minisign.cjs')
const { source, releaseAssetUrl } = require('../electron/updateSource.cjs')

function fixture(t) {
  const fixtures = path.resolve(__dirname, '../../output/tests/github-releases')
  fs.mkdirSync(fixtures, { recursive: true })
  const root = fs.mkdtempSync(path.join(fixtures, 'case-'))
  t.after(() => {
    if (!path.resolve(root).startsWith(`${fixtures}${path.sep}case-`)) throw new Error('Unexpected test cleanup path')
    fs.rmSync(root, { recursive: true, force: true })
  })
  const write = (name, bytes) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
  }
  const json = value => `${JSON.stringify(value, null, 2)}\n`
  const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const keyId = crypto.randomBytes(8)
  const wrap = value => Buffer.from(value).toString('base64')
  const publicValue = wrap(`untrusted comment: fixture\n${Buffer.concat([Buffer.from('Ed'), keyId, publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)]).toString('base64')}\n`)
  const sign = bytes => {
    const signature = crypto.sign(null, crypto.createHash('blake2b512').update(bytes).digest(), privateKey)
    const comment = 'timestamp:1\tfile:fixture'
    const global = crypto.sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey)
    return wrap(`untrusted comment: fixture\n${Buffer.concat([Buffer.from('ED'), keyId, signature]).toString('base64')}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`)
  }
  const verify = (bytes, signature) => verifyTauriSignature(bytes, signature, publicValue)
  const setup = Buffer.from('fixture setup'), portable = Buffer.from('fixture portable')
  const tauri = Buffer.from('fixture tauri'), apk = Buffer.from('fixture apk')
  const version = '4.0.2'
  const tauriName = `src-tauri/target/release/bundle/nsis/TarnVeil Tauri Beta_${version}_x64-setup.exe`
  write('package.json', json({ version }))
  write(`release/TarnVeil-Setup-${version}.exe`, setup)
  write(`release/TarnVeil-${version}-portable.exe`, portable)
  write(tauriName, tauri)
  write(`${tauriName}.sig`, sign(tauri))
  write('android/app/build/outputs/apk/direct/release/app-direct-release.apk', apk)
  write('android/app/build/outputs/apk/direct/release/output-metadata.json', json({
    applicationId: 'ru.tarnveil.app', variantName: 'directRelease',
    elements: [{ versionCode: 55, versionName: version, outputFile: 'app-direct-release.apk' }],
  }))
  const desktop = {
    version, updateSource: source.repository, notes: ['Fixture release'],
    downloadUrl: 'https://tarnveil.ru/download/tarnveil-setup.exe', sha256: digest(setup),
    portable: { downloadUrl: 'https://tarnveil.ru/download/tarnveil-portable.exe', sha256: digest(portable) },
    tauri: { downloadUrl: 'https://tarnveil.ru/download/tarnveil-tauri-setup.exe', sha256: digest(tauri) },
  }
  write('public/desktop-release.json', json(desktop))
  write('public/desktop-release.json.sig', sign(Buffer.from(json(desktop))))
  write('public/android-release.json', json({ versionName: version, versionCode: 55, updateSource: source.repository, sha256: digest(apk) }))
  write('public/tauri-updater.json', json({ version, updateSource: source.repository, platforms: { 'windows-x86_64': { signature: sign(tauri), url: desktop.tauri.downloadUrl } } }))
  return { root, write, sign, verify, desktop, tauriName }
}

test('stages byte-identical packages with signed GitHub and legacy manifests', t => {
  const f = fixture(t), plan = releasePlan(f.root, f.verify), stage = path.join(f.root, 'stage')
  stageRelease(plan, stage)
  for (const prefix of ['', 'legacy-site/']) {
    const file = path.join(stage, prefix, 'desktop-release.json')
    fs.writeFileSync(`${file}.sig`, f.sign(fs.readFileSync(file)))
  }
  const verified = verifyRelease(stage, f.verify)
  assert.equal(verified.assets.length, 10)
  assert.equal(plan.github['android-release.json'].downloadUrl, releaseAssetUrl('tarnveil.apk', '4.0.2'))
  assert.equal(plan.legacy['android-release.json'].downloadUrl, 'https://tarnveil.ru/download/tarnveil.apk')
  for (const file of plan.files) assert.deepEqual(fs.readFileSync(file.file), fs.readFileSync(path.join(stage, file.name)))
  assert.throws(() => stageRelease(plan, stage), /exist/i)
  fs.appendFileSync(path.join(stage, 'tarnveil-setup.exe'), 'tampered')
  assert.throws(() => verifyRelease(stage, f.verify), /Checksum mismatch/)
})

test('refuses stale binaries before staging', t => {
  const f = fixture(t)
  f.write('release/TarnVeil-Setup-4.0.2.exe', 'stale package')
  assert.throws(() => releasePlan(f.root, f.verify), /mismatched release artifact/)
})

test('refuses altered metadata even when the installer matches', t => {
  const f = fixture(t)
  f.write('public/desktop-release.json', JSON.stringify({ ...f.desktop, notes: ['tampered'] }))
  assert.throws(() => releasePlan(f.root, f.verify), /not signed/)
})

test('refuses a mixed Android build or store package', t => {
  const f = fixture(t)
  f.write('android/app/build/outputs/apk/direct/release/output-metadata.json', JSON.stringify({ applicationId: 'ru.tarnveil.app', variantName: 'storeRelease', elements: [{ versionCode: 54, versionName: '4.0.1', outputFile: 'app-direct-release.apk' }] }))
  assert.throws(() => releasePlan(f.root, f.verify), /direct APK metadata/)
})

test('refuses pre-migration manifests and an unsigned Tauri installer', t => {
  const f = fixture(t)
  f.write(`${f.tauriName}.sig`, 'invalid signature')
  assert.throws(() => releasePlan(f.root, f.verify), /Invalid Tauri/)
  const old = { ...f.desktop }
  delete old.updateSource
  f.write('public/desktop-release.json', JSON.stringify(old))
  assert.throws(() => releasePlan(f.root, f.verify), /predate the GitHub updater/)
})

const assert = require('node:assert/strict')
const test = require('node:test')
const { releaseAssetUrl, requireTrustedUpdateUrl } = require('./updateSource.cjs')
const { TAURI_UPDATER_PUBLIC_KEY } = require('./minisign.cjs')

test('pins metadata and downloads to our GitHub repository', () => {
  assert.equal(releaseAssetUrl('desktop-release.json'), 'https://github.com/Amesu-afk/TarnVeil/releases/latest/download/desktop-release.json')
  const url = releaseAssetUrl('tarnveil-setup.exe', '4.0.2')
  assert.equal(requireTrustedUpdateUrl(url).href, url)
  assert.throws(() => releaseAssetUrl('../secret'))
  assert.throws(() => releaseAssetUrl('tarnveil.apk', '4.0.2/other'))
})

test('Tauri endpoint and packaged Electron configuration use the same release source', () => {
  const tauri = require('../src-tauri/tauri.conf.json')
  assert.deepEqual(tauri.plugins.updater.endpoints, [releaseAssetUrl('tauri-updater.json')])
  assert.equal(tauri.plugins.updater.pubkey, TAURI_UPDATER_PUBLIC_KEY)
  assert.ok(require('../package.json').build.files.includes('update-source.json'))
})

test('accepts only our repository asset CDN during redirects', () => {
  const url = 'https://release-assets.githubusercontent.com/github-production-release-asset/1280308208/abcd-1234?token=temporary'
  assert.throws(() => requireTrustedUpdateUrl(url))
  assert.equal(requireTrustedUpdateUrl(url, true).href, url)
  assert.throws(() => requireTrustedUpdateUrl(url.replace('1280308208', '123'), true))
})

test('rejects external repositories, credentials, insecure URLs and unexpected files', () => {
  for (const url of [
    'http://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk',
    'https://github.com/evil/TarnVeil/releases/download/v4.0.2/tarnveil.apk',
    'https://github.com/Amesu-afk/TarnVeil-evil/releases/download/v4.0.2/tarnveil.apk',
    'https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/evil.exe',
    'https://user:password@github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk',
    'https://github.com:444/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk',
    'https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk?redirect=evil',
    'https://release-assets.githubusercontent.com.evil.test/github-production-release-asset/1280308208/abcd',
  ]) assert.throws(() => requireTrustedUpdateUrl(url, true), url)
  assert.equal(requireTrustedUpdateUrl('https://tarnveil.ru/download/tarnveil-setup.exe').hostname, 'tarnveil.ru')
})

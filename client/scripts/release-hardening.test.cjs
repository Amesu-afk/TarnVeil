const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const clientRoot = path.resolve(__dirname, '..')
const scriptsRoot = path.join(clientRoot, 'scripts')
const quotePs = value => `'${String(value).replace(/'/g, "''")}'`

function fixture(t) {
  const fixtures = path.resolve(clientRoot, '../../output/tests/release-hardening')
  fs.mkdirSync(fixtures, { recursive: true })
  const root = fs.mkdtempSync(path.join(fixtures, 'case-'))
  t.after(() => {
    if (!path.resolve(root).startsWith(`${fixtures}${path.sep}case-`)) throw new Error('Unexpected test cleanup path')
    fs.rmSync(root, { recursive: true, force: true })
  })
  return root
}

function cleanReleaseEnv(overrides = {}) {
  const env = { ...process.env }
  for (const name of [
    'TAURI_SIGNING_PRIVATE_KEY_PATH',
    'TAURI_SIGNING_PRIVATE_KEY',
    'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
    'TAURI_SIGNING_PRIVATE_KEY_PASSWORD_FILE',
    'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD', 'WIN_CSC_CERT_SHA256', 'CSC_LINK', 'CSC_KEY_PASSWORD',
    'ANDROID_RELEASE_CERT_SHA256',
  ]) delete env[name]
  return { ...env, ...overrides }
}

function runPowerShell(command, env = {}) {
  return spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command,
  ], { env: cleanReleaseEnv(env), encoding: 'utf8' })
}

function outputOf(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

function assertPowerShellFailure(result, pattern) {
  assert.notEqual(result.status, 0, outputOf(result))
  assert.match(outputOf(result), pattern)
}

// Release scripts and the OS signature tooling are Windows-only. Static policy
// tests below still run on every platform; behavioural PowerShell tests do not.
const testWindows = process.platform === 'win32' ? test : test.skip

test('Capacitor requires the modern origin-scoped WebView bridge', () => {
  const config = fs.readFileSync(path.join(clientRoot, 'capacitor.config.ts'), 'utf8')
  assert.match(config, /minWebViewVersion:\s*100\b/)
  assert.match(config, /useLegacyBridge:\s*false\b/)

  const activity = fs.readFileSync(path.join(
    clientRoot, 'android/app/src/main/java/ru/tarnveil/app/MainActivity.java',
  ), 'utf8')
  const guard = activity.indexOf('WebViewSecurityPolicy.isSecureBridgeAvailable(this)')
  const bridgeConstruction = activity.indexOf('super.onCreate(savedInstanceState)')
  assert.ok(guard >= 0, 'MainActivity must enforce the WebView policy')
  assert.ok(bridgeConstruction > guard, 'The policy must run before Capacitor can add its legacy interface')
})

test('distribution commands gate Authenticode before writing release hashes', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(clientRoot, 'package.json'), 'utf8'))
  assert.match(pkg.scripts['dist:win'], /electron-builder --win.*verify-authenticode\.ps1 -ElectronOnly.*gen-desktop-hashes\.cjs/)
  assert.match(pkg.scripts['dist:tauri'], /tauri build.*verify-authenticode\.ps1 -TauriOnly.*gen-tauri-update\.cjs.*gen-desktop-hashes\.cjs/)
  assert.ok(pkg.scripts['test:release'].includes('release-hardening.test.cjs'))
  // Certificate material belongs in the environment, never in tracked config.
  assert.doesNotMatch(JSON.stringify(pkg.build.win), /certificate(File|Password)/i)
})

test('Android release requires and compares the expected certificate fingerprint', () => {
  const release = fs.readFileSync(path.join(scriptsRoot, 'release-android.ps1'), 'utf8')
  const requirement = release.indexOf('ANDROID_RELEASE_CERT_SHA256 is required')
  const build = release.indexOf('npm run cap:sync')
  assert.ok(requirement >= 0 && requirement < build, 'Missing identity must fail before cap:sync')
  assert.match(release, /apksigner verify --verbose --print-certs/)
  assert.match(release, /Assert-ApksignerCertificateFingerprint/)
})

testWindows('Tauri loader refuses an implicit password beside the private key', t => {
  const root = fixture(t)
  const key = path.join(root, 'tarnveil-updater.key')
  const adjacentPassword = path.join(root, 'tarnveil-updater.password')
  fs.writeFileSync(key, 'fixture-private-key')
  fs.writeFileSync(adjacentPassword, 'must-not-be-loaded')

  const loader = path.join(scriptsRoot, 'load-tauri-signing-key.ps1')
  const result = runPowerShell(`. ${quotePs(loader)}`, {
    TAURI_SIGNING_PRIVATE_KEY_PATH: key,
  })
  assertPowerShellFailure(result, /set TAURI_SIGNING_PRIVATE_KEY_PASSWORD/)
})

testWindows('Tauri loader accepts the password environment variable without reading the adjacent file', t => {
  const root = fixture(t)
  const key = path.join(root, 'tarnveil-updater.key')
  fs.writeFileSync(key, 'fixture-private-key')
  fs.writeFileSync(path.join(root, 'tarnveil-updater.password'), 'wrong-adjacent-password')
  const loader = path.join(scriptsRoot, 'load-tauri-signing-key.ps1')
  const result = runPowerShell(`
    . ${quotePs(loader)}
    if ($env:TAURI_SIGNING_PRIVATE_KEY -cne 'fixture-private-key') { exit 21 }
    if ($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -cne 'fixture-env-password') { exit 22 }
  `, {
    TAURI_SIGNING_PRIVATE_KEY_PATH: key,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture-env-password',
  })
  assert.equal(result.status, 0, outputOf(result))
})

testWindows('Tauri loader accepts an explicitly separate password file', t => {
  const root = fixture(t)
  const key = path.join(root, 'tarnveil-updater.key')
  const passwordFile = path.join(root, 'secrets', 'updater-password.txt')
  fs.writeFileSync(key, 'fixture-private-key')
  fs.mkdirSync(path.dirname(passwordFile), { recursive: true })
  fs.writeFileSync(passwordFile, 'fixture-file-password\r\n')
  const loader = path.join(scriptsRoot, 'load-tauri-signing-key.ps1')
  const result = runPowerShell(`
    . ${quotePs(loader)}
    if ($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -cne 'fixture-file-password') { exit 23 }
  `, {
    TAURI_SIGNING_PRIVATE_KEY_PATH: key,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD_FILE: passwordFile,
  })
  assert.equal(result.status, 0, outputOf(result))
})

testWindows('Tauri loader rejects the adjacent password and the key itself as explicit files', t => {
  const root = fixture(t)
  const key = path.join(root, 'tarnveil-updater.key')
  const adjacent = path.join(root, 'tarnveil-updater.password')
  fs.writeFileSync(key, 'fixture-private-key')
  fs.writeFileSync(adjacent, 'fixture-password')
  const loader = path.join(scriptsRoot, 'load-tauri-signing-key.ps1')
  for (const passwordFile of [adjacent, key]) {
    const result = runPowerShell(`. ${quotePs(loader)}`, {
      TAURI_SIGNING_PRIVATE_KEY_PATH: key,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD_FILE: passwordFile,
    })
    assertPowerShellFailure(result, /separate password file/)
  }
})

testWindows('Windows release fails closed without an owner-provided certificate', () => {
  const policy = path.join(scriptsRoot, 'verify-authenticode.ps1')
  const missingCertificate = runPowerShell(`
    . ${quotePs(policy)}
    Assert-WindowsSigningEnvironment
  `)
  assertPowerShellFailure(missingCertificate, /WIN_CSC_LINK \(or CSC_LINK\)/)

  const missingPassword = runPowerShell(`
    . ${quotePs(policy)}
    Assert-WindowsSigningEnvironment
  `, { WIN_CSC_LINK: 'fixture-certificate' })
  assertPowerShellFailure(missingPassword, /WIN_CSC_KEY_PASSWORD \(or CSC_KEY_PASSWORD\)/)

  const missingFingerprint = runPowerShell(`
    . ${quotePs(policy)}
    Assert-WindowsSigningEnvironment
  `, { WIN_CSC_LINK: 'fixture-certificate', WIN_CSC_KEY_PASSWORD: 'fixture-password' })
  assertPowerShellFailure(missingFingerprint, /WIN_CSC_CERT_SHA256/)

  for (const script of ['release-desktop.ps1', 'release-tauri.ps1']) {
    const release = runPowerShell(`& ${quotePs(path.join(scriptsRoot, script))}`)
    assertPowerShellFailure(release, /Authenticode certificate is required/)
  }
})

testWindows('Windows release normalizes standard electron-builder environment fallbacks', () => {
  const policy = path.join(scriptsRoot, 'verify-authenticode.ps1')
  const fallback = runPowerShell(`
    . ${quotePs(policy)}
    Assert-WindowsSigningEnvironment
    if ($env:WIN_CSC_LINK -cne 'fixture-csc-link') { exit 31 }
    if ($env:WIN_CSC_KEY_PASSWORD -cne 'fixture-csc-password') { exit 32 }
  `, { CSC_LINK: 'fixture-csc-link', CSC_KEY_PASSWORD: 'fixture-csc-password', WIN_CSC_CERT_SHA256: 'ab'.repeat(32) })
  assert.equal(fallback.status, 0, outputOf(fallback))

  const preferred = runPowerShell(`
    . ${quotePs(policy)}
    Assert-WindowsSigningEnvironment
    if ($env:WIN_CSC_LINK -cne 'fixture-win-link') { exit 33 }
    if ($env:WIN_CSC_KEY_PASSWORD -cne 'fixture-win-password') { exit 34 }
  `, {
    WIN_CSC_LINK: 'fixture-win-link', WIN_CSC_KEY_PASSWORD: 'fixture-win-password', WIN_CSC_CERT_SHA256: 'ab'.repeat(32),
    CSC_LINK: 'ignored-csc-link', CSC_KEY_PASSWORD: 'ignored-csc-password',
  })
  assert.equal(preferred.status, 0, outputOf(preferred))
})

testWindows('Authenticode gate rejects NotSigned and every non-Valid status', () => {
  const policy = path.join(scriptsRoot, 'verify-authenticode.ps1')
  const valid = runPowerShell(`
    . ${quotePs(policy)}
    Assert-AuthenticodeSignature -Signature ([PSCustomObject]@{ Status = 'Valid' }) -InstallerPath 'fixture.exe'
  `)
  assert.equal(valid.status, 0, outputOf(valid))

  for (const status of ['NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError']) {
    const result = runPowerShell(`
      . ${quotePs(policy)}
      Assert-AuthenticodeSignature -Signature ([PSCustomObject]@{ Status = ${quotePs(status)} }) -InstallerPath 'fixture.exe'
    `)
    assertPowerShellFailure(result, status === 'NotSigned' ? /Authenticode NotSigned/ : /not Valid/)
  }
})

testWindows('Authenticode gate verifies the owner-approved certificate fingerprint', () => {
  const policy = path.join(scriptsRoot, 'verify-authenticode.ps1')
  const expected = 'ab'.repeat(32)
  const wrong = runPowerShell(`
    . ${quotePs(policy)}
    $signature = [PSCustomObject]@{
      Status = 'Valid'
      SignerCertificate = [PSCustomObject]@{ Thumbprint = '${'cd'.repeat(32)}' }
    }
    Assert-AuthenticodeSignature -Signature $signature -InstallerPath 'fixture.exe'
  `, { WIN_CSC_CERT_SHA256: expected })
  assertPowerShellFailure(wrong, /SHA-256 mismatch/)

  const valid = runPowerShell(`
    . ${quotePs(policy)}
    $signature = [PSCustomObject]@{
      Status = 'Valid'
      SignerCertificate = [PSCustomObject]@{ Thumbprint = '${expected}' }
    }
    Assert-AuthenticodeSignature -Signature $signature -InstallerPath 'fixture.exe'
  `, { WIN_CSC_CERT_SHA256: expected })
  assert.equal(valid.status, 0, outputOf(valid))
})

testWindows('Authenticode installer gate checks every artifact and rejects any NotSigned file', t => {
  const root = fixture(t)
  const validInstaller = path.join(root, 'valid.exe')
  const unsignedInstaller = path.join(root, 'unsigned.exe')
  fs.writeFileSync(validInstaller, 'fixture')
  fs.writeFileSync(unsignedInstaller, 'fixture')
  const policy = path.join(scriptsRoot, 'verify-authenticode.ps1')
  const result = runPowerShell(`
    . ${quotePs(policy)}
    $reader = {
      param($installer)
      if ($installer -like '*unsigned.exe') { [PSCustomObject]@{ Status = 'NotSigned' } }
      else { [PSCustomObject]@{ Status = 'Valid' } }
    }
    Assert-AuthenticodeInstallers -InstallerPaths @(${quotePs(validInstaller)}, ${quotePs(unsignedInstaller)}) -SignatureReader $reader
  `)
  assertPowerShellFailure(result, /Authenticode NotSigned/)
})

testWindows('Android fingerprint policy accepts normalized SHA-256 from apksigner', () => {
  const policy = path.join(scriptsRoot, 'android-signing-policy.ps1')
  const digest = 'AB'.repeat(32)
  const expected = digest.match(/../g).join(':')
  const output = [
    'Signer #1 certificate DN: CN=Fixture',
    `Signer #1 certificate SHA-256 digest: ${digest}`,
    'Signer #1 key algorithm: RSA',
  ].join('\r\n')
  const result = runPowerShell(`
    . ${quotePs(policy)}
    Assert-ApksignerCertificateFingerprint -ApksignerOutput ${quotePs(output)} -ExpectedFingerprint ${quotePs(expected)}
  `)
  assert.equal(result.status, 0, outputOf(result))
})

testWindows('Android fingerprint policy fails closed on wrong, missing, or non-primary identities', () => {
  const policy = path.join(scriptsRoot, 'android-signing-policy.ps1')
  const expected = 'ab'.repeat(32)
  const wrong = 'cd'.repeat(32)
  const cases = [
    { output: `Signer #1 certificate SHA-256 digest: ${wrong}`, pattern: /SHA-256 mismatch/ },
    { output: 'Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true', pattern: /did not contain exactly one Signer #1/ },
    {
      output: `Signer #1 certificate SHA-256 digest: ${wrong}\nSigner #2 certificate SHA-256 digest: ${expected}`,
      pattern: /SHA-256 mismatch/,
    },
  ]
  for (const item of cases) {
    const result = runPowerShell(`
      . ${quotePs(policy)}
      Assert-ApksignerCertificateFingerprint -ApksignerOutput ${quotePs(item.output)} -ExpectedFingerprint ${quotePs(expected)}
    `)
    assertPowerShellFailure(result, item.pattern)
  }

  const malformed = runPowerShell(`
    . ${quotePs(policy)}
    Normalize-AndroidCertificateSha256 -Fingerprint 'not-a-fingerprint'
  `)
  assertPowerShellFailure(malformed, /exactly 64 hexadecimal digits/)
})

testWindows('Android release stops before building without an expected fingerprint', () => {
  const release = runPowerShell(`& ${quotePs(path.join(scriptsRoot, 'release-android.ps1'))} -Flavor direct`)
  assertPowerShellFailure(release, /ANDROID_RELEASE_CERT_SHA256 is required/)
})

testWindows('changed PowerShell release scripts parse without errors', () => {
  const files = [
    'load-tauri-signing-key.ps1',
    'release-tauri.ps1',
    'release-desktop.ps1',
    'release-android.ps1',
    'verify-authenticode.ps1',
    'android-signing-policy.ps1',
  ].map(name => path.join(scriptsRoot, name))
  const result = runPowerShell(`
    $failed = $false
    foreach ($file in @(${files.map(quotePs).join(', ')}) ) {
      $tokens = $null
      $errors = $null
      [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors) | Out-Null
      if ($errors.Count -gt 0) {
        $failed = $true
        $errors | ForEach-Object { Write-Error "\${file}: $($_.Message)" }
      }
    }
    if ($failed) { exit 35 }
  `)
  assert.equal(result.status, 0, outputOf(result))
})

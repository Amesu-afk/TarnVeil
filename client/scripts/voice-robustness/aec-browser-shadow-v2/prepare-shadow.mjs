import { spawnSync } from 'node:child_process'
import { access, copyFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { atomicWrite, digest } from '../checkpoint.mjs'
import { resolvePlaywright } from '../aec-browser-shadow/playwright-resolve.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const client = resolve(scripts, '../../..')
const repo = resolve(client, '..')
const output = resolve(repo, 'output/aec-browser-shadow-v2-20261130')
const v1Output = resolve(repo, 'output/aec-browser-shadow-v1-20261130-resume')
const fixtures = join(output, 'fixtures')
await mkdir(fixtures, { recursive: true })
const gatesPath = join(scripts, 'gates.json')
const gatesBytes = await readFile(gatesPath)
const gates = JSON.parse(gatesBytes)
const requiredPolicyFiles = [
  'client/scripts/voice-robustness/shared-selected-delay-return-v2.ts',
  'client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts',
]
for (const path of requiredPolicyFiles) {
  if (!await access(resolve(repo, path)).then(() => true, () => false)) throw new Error(`BLOCKED: policy v2 file is not ready: ${path}`)
}
validatePolicyContract()
const frozenPath = join(output, 'frozen-inputs.json')
if (await access(frozenPath).then(() => true, () => false)) {
  const frozen = JSON.parse(await readFile(frozenPath, 'utf8'))
  if (frozen.gatesSha256 !== digest(gatesBytes)) throw new Error('Frozen gates changed; refusing to overwrite v2 evidence')
  await validateFrozen(frozen)
  console.log('Frozen v2 inputs valid:', frozenPath)
} else {
  const v1ManifestBytes = await readFile(join(v1Output, 'fixture-manifest.json'))
  const v1Manifest = JSON.parse(v1ManifestBytes)
  for (const fixture of v1Manifest.fixtures) await copyFile(join(v1Output, fixture.path), join(fixtures, fixture.path.replace(/^fixtures\//, '')))
  const scenes = v1Manifest.scenes.map(scene => ({ ...structuredClone(scene), vadMode: 'parity-no-optional-vad', clockAnchorIntervalSeconds: 30 }))
  const soak = scenes.find(scene => scene.id === 'soak-10m')
  soak.snapshotOffsetsSeconds = Array.from({ length: 20 }, (_, index) => 10 + index * 30)
  const noEcho = scenes.find(scene => scene.id === 'no-echo-normal')
  scenes.push({ ...structuredClone(noEcho), id: 'production-vad-characterization', vadMode: 'production', durationSeconds: 16, captureMode: 'raw' })
  const lifecycle = {
    cycles: 100,
    echoReferenceFile: 'echo-only-direct-reference.wav',
    cleanNearFile: 'no-echo-normal-near.wav',
    plannedDurationSeconds: 600,
    probeSamples: 19200,
    echoBurstSeconds: 4.0,
  }
  const manifest = { schema: 'aec-browser-shadow-v2-fixtures-v1', sampleRate: 48000, originalInputs: v1Manifest.originalInputs, v1ManifestSha256: digest(v1ManifestBytes), scenes, fixtures: v1Manifest.fixtures, lifecycle }
  await atomicWrite(join(output, 'fixture-manifest.json'), JSON.stringify(manifest, null, 2))
  const playwright = await resolvePlaywright()
  const harnessFiles = await listFiles(scripts)
  const candidateSources = [
    'shared-selected-delay-return-v2.ts', 'aec-shadow-current-smartnet-v2.ts',
    'aec-cold-start-policy.ts', 'echo-restoration-v2.ts', 'residual-speech-protection-v2.ts',
    'shared-selected-delay-return.ts', 'shared-echo-core.ts', 'selected-delay-return.ts', 'fast-return-echo.ts',
    'reliable-delay-return.ts', 'stable-return-echo.ts', 'reliable-delay-echo.ts', 'reference-evidence.ts',
    'return-presence.ts', 'fast-spectral-return-presence.ts', 'aecFft.ts',
  ].map(name => `client/scripts/voice-robustness/${name}`)
  const smartNetSources = [
    'smartnet.ts', 'smartnetWorker.ts', 'smartnetWorklet.ts', 'smartnetDsp.ts', 'smartnetPlayout.ts',
    'smartnetQuietProtection.ts', 'smartnetPauseProtection.ts', 'smartnetPauseRuntime.ts', 'smartnetVadResampler.ts',
    'smartnetVadWorker.ts', 'smartnetDiagnostics.ts', 'smartnetNativeRuntime.ts', 'smartnetNativeBridge.ts', 'audioTuning.ts', 'workletLoader.ts',
  ].map(name => `client/src/lib/audio/${name}`)
  const infrastructure = ['client/vite.config.ts', 'client/package.json', 'client/package-lock.json', 'docs/smartnet-aec-shadow-v1.md']
  const sources = {}
  for (const path of [...new Set([...candidateSources, ...smartNetSources, ...infrastructure, ...harnessFiles])]) sources[path] = digest(await readFile(resolve(repo, path)))
  const sidecarPath = 'client/smartnet-assets/smartnet-v54-clicks-v1.json'
  const modelPath = 'client/smartnet-assets/smartnet-v54-clicks-v1.onnx'
  const sidecarBytes = await readFile(resolve(repo, sidecarPath)), sidecar = JSON.parse(sidecarBytes)
  const modelSha256 = digest(await readFile(resolve(repo, modelPath)))
  if (sidecar.model !== gates.identity.model || sidecar.sha256 !== modelSha256) throw new Error('Current SmartNet model/sidecar mismatch')
  const inputs = {}
  for (const name of (await readdir(fixtures)).filter(name => name.endsWith('.wav')).sort()) inputs[`output/aec-browser-shadow-v2-20261130/fixtures/${name}`] = digest(await readFile(join(fixtures, name)))
  const preservation = {
    v1Harness: 'client/scripts/voice-robustness/aec-browser-shadow',
    v1Output: 'output/aec-browser-shadow-v1-20261130-resume',
    v1EvidenceSha256: digest(await readFile(join(v1Output, 'evidence-sha256.txt'))),
    v1GatesSha256: digest(await readFile(resolve(repo, 'client/scripts/voice-robustness/aec-browser-shadow/gates.json'))),
    action: 'V1 sources and artifacts are read-only and preserved; v2 uses a new directory and output root.',
  }
  const frozen = {
    id: gates.id, declaredAtUtc: new Date().toISOString(), declaredBeforeInference: true,
    gatesSha256: digest(gatesBytes), gates,
    model: { path: modelPath, sha256: modelSha256, sidecarPath, sidecarSha256: digest(sidecarBytes), sidecar },
    candidate: { path: gates.identity.candidate, sha256: sources[gates.identity.candidate] },
    sources, inputs, fixtureManifestSha256: digest(await readFile(join(output, 'fixture-manifest.json'))),
    playwright: { version: playwright.version, packageDir: relative(repo, playwright.packageDir) || playwright.packageDir },
    node: process.version, platform: process.platform, preservation,
  }
  await atomicWrite(frozenPath, JSON.stringify(frozen, null, 2))
  await validateFrozen(frozen)
  console.log('Frozen v2 inputs written:', frozenPath)
  console.log('Model SHA-256:', modelSha256)
  console.log('Candidate SHA-256:', frozen.candidate.sha256)
  console.log('Scenes:', scenes.length, 'lifecycle cycles:', lifecycle.cycles)
}

function validatePolicyContract() {
  const candidateUrl = pathToFileURL(resolve(repo, 'client/scripts/voice-robustness/shared-selected-delay-return-v2.ts')).href
  const smartnetUrl = pathToFileURL(resolve(repo, 'client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts')).href
  const code = `import { registerHooks } from 'node:module';registerHooks({resolve(s,c,next){try{return next(s,c)}catch(e){if(!s.startsWith('.'))throw e;return next(s+'.ts',c)}}});const c=await import(${JSON.stringify(candidateUrl)});const s=await import(${JSON.stringify(smartnetUrl)});if(typeof c.LinearReturnEcho!=='function'||typeof s.renderCurrentSmartNetV2!=='function')throw Error('BLOCKED: policy v2 exports missing');const x=new c.LinearReturnEcho();for(const [k,t] of [['coldConfirmed','boolean'],['preciseReturn','boolean'],['returnAbsent','boolean'],['removedPower','number']])if(typeof x[k]!==t)throw Error('BLOCKED: policy candidate telemetry missing '+k+':'+t);x.dispose?.()`
  const result = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', code], { cwd: client, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || 'BLOCKED: policy v2 contract validation failed')
}

async function validateFrozen(frozen) {
  for (const [path, expected] of Object.entries(frozen.sources)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen source changed: ${path}`)
  for (const [path, expected] of Object.entries(frozen.inputs)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen input changed: ${path}`)
  if (digest(await readFile(resolve(repo, frozen.model.path))) !== frozen.model.sha256) throw new Error('Frozen model changed')
  if (digest(await readFile(join(output, 'fixture-manifest.json'))) !== frozen.fixtureManifestSha256) throw new Error('Frozen fixture manifest changed')
}
async function listFiles(root) {
  const result = []
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (/\.(?:mjs|ts|json|html|md)$/.test(entry.name)) result.push(relative(repo, path).replaceAll('\\', '/'))
    }
  }
  await walk(root)
  return result.sort()
}

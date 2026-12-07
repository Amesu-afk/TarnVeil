import { access, mkdir, readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav, writeWav } from '../../wav.mjs'
import { atomicWrite, digest } from '../checkpoint.mjs'
import { resolvePlaywright } from './playwright-resolve.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const client = resolve(scripts, '../../..')
const repo = resolve(client, '..')
const output = resolve(repo, 'output/aec-browser-shadow-v1-20261130-resume')
const fixtures = join(output, 'fixtures')
const refresh = process.argv.includes('--refresh')
await mkdir(fixtures, { recursive: true })

const gatesPath = join(scripts, 'gates.json')
const gatesBytes = await readFile(gatesPath)
const gates = JSON.parse(gatesBytes)
const frozenPath = join(output, 'frozen-inputs.json')
if (!refresh && await access(frozenPath).then(() => true, () => false)) {
  const frozen = JSON.parse(await readFile(frozenPath, 'utf8'))
  if (frozen.gatesSha256 !== digest(gatesBytes)) throw new Error('Frozen gates changed; prepare again before inference')
  console.log('Frozen inputs already exist; validating sources and inputs.')
  await validateFrozen(frozen)
  console.log('Frozen inputs valid:', frozenPath)
} else {
  await buildFixtures()
  const playwright = await resolvePlaywright()
  const harnessFiles = await listFiles(scripts)
  const candidateSources = [
    'shared-selected-delay-return.ts', 'shared-echo-core.ts', 'selected-delay-return.ts',
    'fast-return-echo.ts', 'reliable-delay-return.ts', 'stable-return-echo.ts',
    'reliable-delay-echo.ts', 'reference-evidence.ts', 'return-presence.ts',
    'fast-spectral-return-presence.ts', 'aecFft.ts',
  ].map(name => `client/scripts/voice-robustness/${name}`)
  const smartNetSources = [
    'smartnet.ts', 'smartnetWorker.ts', 'smartnetWorklet.ts', 'smartnetDsp.ts',
    'smartnetPlayout.ts', 'smartnetQuietProtection.ts', 'smartnetPauseProtection.ts',
    'smartnetPauseRuntime.ts', 'smartnetVadResampler.ts', 'smartnetVadWorker.ts',
    'smartnetDiagnostics.ts', 'smartnetNativeRuntime.ts', 'smartnetNativeBridge.ts',
    'audioTuning.ts', 'workletLoader.ts',
  ].map(name => `client/src/lib/audio/${name}`)
  const infrastructure = ['client/vite.config.ts', 'client/package.json', 'client/package-lock.json', 'docs/smartnet-aec-shadow-v1.md']
  const sources = {}
  for (const path of [...new Set([...candidateSources, ...smartNetSources, ...infrastructure, ...harnessFiles])]) {
    const absolute = resolve(repo, path)
    try { sources[path] = digest(await readFile(absolute)) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const sidecarPath = 'client/smartnet-assets/smartnet-v54-clicks-v1.json'
  const modelPath = 'client/smartnet-assets/smartnet-v54-clicks-v1.onnx'
  const sidecarBytes = await readFile(resolve(repo, sidecarPath))
  const sidecar = JSON.parse(sidecarBytes)
  const modelSha256 = digest(await readFile(resolve(repo, modelPath)))
  if (sidecar.model !== gates.identity.model || sidecar.sha256 !== modelSha256) throw new Error('Current SmartNet model/sidecar mismatch')
  const candidatePath = 'client/scripts/voice-robustness/shared-selected-delay-return.ts'
  if (sources[candidatePath] !== gates.identity.candidateExpectedSha256) throw new Error('Frozen candidate hash mismatch')
  const fixtureFiles = (await readdir(fixtures)).filter(name => name.endsWith('.wav')).sort()
  const inputs = {}
  for (const name of fixtureFiles) inputs[`output/aec-browser-shadow-v1-20261130-resume/fixtures/${name}`] = digest(await readFile(join(fixtures, name)))
  const manifestBytes = await readFile(join(output, 'fixture-manifest.json'))
  const frozen = {
    id: gates.id,
    declaredAtUtc: new Date().toISOString(),
    declaredBeforeInference: true,
    gatesSha256: digest(gatesBytes),
    gates,
    model: { path: modelPath, sha256: modelSha256, sidecarPath, sidecarSha256: digest(sidecarBytes), sidecar },
    candidate: { path: candidatePath, sha256: sources[candidatePath] },
    sources,
    inputs,
    fixtureManifestSha256: digest(manifestBytes),
    playwright: { version: playwright.version, packageDir: relative(repo, playwright.packageDir) || playwright.packageDir },
    node: process.version,
    platform: process.platform,
  }
  await atomicWrite(frozenPath, JSON.stringify(frozen, null, 2))
  await validateFrozen(frozen)
  console.log('Frozen inputs written:', frozenPath)
  console.log('Model SHA-256:', modelSha256)
  console.log('Candidate SHA-256:', sources[candidatePath])
  console.log('aecFft SHA-256:', sources['client/scripts/voice-robustness/aecFft.ts'])
}

async function validateFrozen(frozen) {
  for (const [path, expected] of Object.entries(frozen.sources)) {
    const actual = digest(await readFile(resolve(repo, path)))
    if (actual !== expected) throw new Error(`Frozen source changed: ${path}`)
  }
  for (const [path, expected] of Object.entries(frozen.inputs)) {
    const actual = digest(await readFile(resolve(repo, path)))
    if (actual !== expected) throw new Error(`Frozen input changed: ${path}`)
  }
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

async function buildFixtures() {
  const base = 'output/voice-residual-reference-20261021/fresh/echo/p261-from-p262-no-echo'
  const referenceBytes = await readFile(resolve(repo, `${base}-reference.wav`))
  const targetBytes = await readFile(resolve(repo, `${base}-target.wav`))
  const reference = readWav(referenceBytes)
  const target = readWav(targetBytes)
  if (reference.sampleRate !== 48000 || target.sampleRate !== 48000) throw new Error('Expected 48 kHz fixtures')
  const originalInputs = {
    reference: { path: `${base}-reference.wav`, sha256: digest(referenceBytes) },
    target: { path: `${base}-target.wav`, sha256: digest(targetBytes) },
  }
  const scenes = [
    { id: 'no-echo-normal', durationSeconds: 16, echoProfile: 'none', near: 'target', nearScale: 1 },
    { id: 'no-echo-quiet', durationSeconds: 16, echoProfile: 'none', near: 'target', nearScale: 0.03 },
    { id: 'no-echo-silence', durationSeconds: 16, echoProfile: 'none', near: 'zero' },
    { id: 'double-talk-direct', durationSeconds: 16, echoProfile: 'direct', near: 'target', nearScale: 1 },
    { id: 'double-talk-room', durationSeconds: 16, echoProfile: 'room', near: 'target', nearScale: 1 },
    { id: 'echo-only-direct', durationSeconds: 16, echoProfile: 'direct', near: 'zero' },
    { id: 'echo-only-room', durationSeconds: 16, echoProfile: 'room', near: 'zero' },
    { id: 'echo-disappears', durationSeconds: 16, echoProfile: 'direct', near: 'zero', echoOffAtSeconds: 8 },
    { id: 'noise-colored', durationSeconds: 12, echoProfile: 'none', near: 'colored', far: 'zero' },
    { id: 'noise-fan', durationSeconds: 12, echoProfile: 'none', near: 'fan', far: 'zero' },
    { id: 'noise-clicks-soft', durationSeconds: 12, echoProfile: 'none', near: 'clicks-soft', far: 'zero' },
    { id: 'noise-clicks-strong', durationSeconds: 12, echoProfile: 'none', near: 'clicks-strong', far: 'zero' },
    { id: 'noise-nonlinear', durationSeconds: 12, echoProfile: 'nonlinear', near: 'colored-near', far: 'colored-far' },
    { id: 'timing-impulse', durationSeconds: 4, echoProfile: 'none', near: 'impulses', far: 'zero' },
    { id: 'reset-stale', durationSeconds: 20, echoProfile: 'direct', near: 'target', nearScale: 1, echoOffAtSeconds: 8, resetAtSeconds: 12 },
    { id: 'dispose-recreate', durationSeconds: 6, echoProfile: 'none', near: 'target', nearScale: 1 },
    { id: 'soak-10m', durationSeconds: 600, echoProfile: 'direct', near: 'target', nearScale: 1, loop: true, captureMode: 'telemetry', snapshotOffsetsSeconds: Array.from({ length: 10 }, (_, i) => 10 + i * 60) },
  ]
  const manifest = { sampleRate: 48000, originalInputs, scenes: [], fixtures: [] }
  for (const [index, scene] of scenes.entries()) {
    const count = scene.loop ? reference.samples.length : scene.durationSeconds * 48000
    let far
    let near
    if (scene.far === 'colored-far') far = noise('colored', count, 1000 + index, 0.10)
    else if (scene.far === 'zero' || scene.near === 'zero' && scene.id.startsWith('noise-')) far = new Float32Array(count)
    else far = fit(reference.samples, count)
    if (scene.near === 'zero') near = new Float32Array(count)
    else if (scene.near === 'target') near = fit(target.samples, count).map(value => value * (scene.nearScale ?? 1))
    else if (scene.near === 'colored') near = noise('colored', count, 2000 + index, 0.10)
    else if (scene.near === 'colored-near') near = noise('colored', count, 3000 + index, 0.05)
    else if (scene.near === 'fan') near = noise('fan', count, 4000 + index, 0.10)
    else if (scene.near === 'clicks-soft') near = noise('clicks', count, 5000 + index, 0.03)
    else if (scene.near === 'clicks-strong') near = noise('clicks', count, 6000 + index, 0.20)
    else if (scene.near === 'impulses') near = impulses(count)
    else throw new Error(`Unknown near fixture: ${scene.near}`)
    const entry = { ...scene, sampleRate: 48000, referenceFile: `${scene.id}-reference.wav`, nearFile: `${scene.id}-near.wav`, referenceSamples: far.length, nearSamples: near.length }
    delete entry.near
    delete entry.far
    delete entry.nearScale
    const referenceFile = join(fixtures, entry.referenceFile)
    const nearFile = join(fixtures, entry.nearFile)
    await atomicWrite(referenceFile, writeWav(far, 48000))
    await atomicWrite(nearFile, writeWav(near, 48000))
    entry.referenceSha256 = digest(await readFile(referenceFile))
    entry.nearSha256 = digest(await readFile(nearFile))
    manifest.scenes.push(entry)
    manifest.fixtures.push({ path: `fixtures/${entry.referenceFile}`, sha256: entry.referenceSha256 }, { path: `fixtures/${entry.nearFile}`, sha256: entry.nearSha256 })
  }
  await atomicWrite(join(output, 'fixture-manifest.json'), JSON.stringify(manifest, null, 2))
}

function fit(source, count) {
  if (source.length === count) return source.slice()
  const result = new Float32Array(count)
  for (let i = 0; i < count; i++) result[i] = source[i % source.length]
  return result
}

function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let value = state
    value = Math.imul(value ^ value >>> 15, value | 1)
    value ^= value + Math.imul(value ^ value >>> 7, value | 61)
    return ((value ^ value >>> 14) >>> 0) / 4294967296
  }
}

function normalize(samples, peak) {
  let maximum = 0
  for (const value of samples) maximum = Math.max(maximum, Math.abs(value))
  if (maximum === 0) return samples
  const scale = peak / maximum
  for (let i = 0; i < samples.length; i++) samples[i] *= scale
  return samples
}

function noise(kind, count, seed, peak) {
  const rng = random(seed)
  const samples = new Float32Array(count)
  let low = 0
  for (let i = 0; i < count; i++) {
    const white = rng() * 2 - 1
    if (kind === 'colored') {
      low += 0.02 * (white - low)
      samples[i] = low
    } else if (kind === 'fan') {
      samples[i] = white * 0.18 + Math.sin(2 * Math.PI * 120 * i / 48000) * 0.55 + Math.sin(2 * Math.PI * 240 * i / 48000) * 0.12
    } else if (kind === 'clicks') {
      samples[i] = white * 0.015
      if (i % 48000 === 12000 || i % 48000 === 36000) {
        for (let j = 0; j < 96 && i + j < count; j++) samples[i + j] += Math.exp(-j / 9) * (rng() * 2 - 1)
      }
    }
  }
  return normalize(samples, peak)
}

function impulses(count) {
  const samples = new Float32Array(count)
  for (const at of [48000, 144000]) {
    for (let j = 0; j < 48 && at + j < count; j++) samples[at + j] = Math.exp(-j / 4) * 0.25
  }
  return samples
}

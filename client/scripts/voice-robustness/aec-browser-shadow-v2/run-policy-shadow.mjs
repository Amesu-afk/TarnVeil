import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { writeWav } from '../../wav.mjs'

if (process.features.typescript !== 'transform') {
  const again = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' })
  process.exit(again.status ?? 1)
}
registerHooks({ resolve(specifier, context, next) { try { return next(specifier, context) } catch (error) { if (!specifier.startsWith('.')) throw error; return next(`${specifier}.ts`, context) } } })

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../../..')
const OUT = resolve(REPO, 'output/aec-browser-shadow-v2-20261130')
const CAPTURES = resolve(OUT, 'full')
const LIFECYCLE = resolve(OUT, 'lifecycle')
const AUDIO = resolve(OUT, 'policy-audio')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
async function atomicWrite(path, bytes) { const temporary = `${path}.tmp-${process.pid}-${Date.now()}`; await writeFile(temporary, bytes); await rename(temporary, path) }
function exact(a, b) {
  if (a.length !== b.length) return { exact: false, samples: Math.min(a.length, b.length), bitMismatches: Math.abs(a.length - b.length), maxAbsoluteDifference: null }
  const aBits = new Uint32Array(a.buffer, a.byteOffset, a.length), bBits = new Uint32Array(b.buffer, b.byteOffset, b.length)
  let bitMismatches = 0, maxAbsoluteDifference = 0
  for (let i = 0; i < a.length; i++) { if (aBits[i] !== bBits[i]) bitMismatches++; maxAbsoluteDifference = Math.max(maxAbsoluteDifference, Math.abs(a[i] - b[i])) }
  return { exact: bitMismatches === 0, samples: a.length, bitMismatches, maxAbsoluteDifference }
}
function readCapture(buffer) {
  if (buffer.length < 12) throw new Error('Short capture')
  const count = buffer.readUInt32LE(0), rate = buffer.readUInt32LE(4), channels = buffer.readUInt32LE(8)
  if (rate !== 48000 || channels !== 10 || buffer.length !== 12 + count * channels * 4) throw new Error('Invalid capture shape')
  return Array.from({ length: channels }, (_, channel) => { const samples = new Float32Array(count); for (let i = 0; i < count; i++) samples[i] = buffer.readFloatLE(12 + (channel * count + i) * 4); return samples })
}
function readLifecycleProbes(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 0, 4) !== 'AECL') throw new Error('Invalid lifecycle probes')
  const count = buffer.readUInt32LE(4), rate = buffer.readUInt32LE(8), channels = buffer.readUInt32LE(12), samples = buffer.readUInt32LE(16)
  if (rate !== 48000 || channels !== 4 || samples !== 19200 || count !== 100 || buffer.length !== 24 + count * channels * samples * 4) throw new Error('Invalid lifecycle probe shape')
  return Array.from({ length: count }, (_, cycle) => Array.from({ length: channels }, (_, channel) => { const result = new Float32Array(samples); for (let i = 0; i < samples; i++) result[i] = buffer.readFloatLE(24 + (cycle * channels + channel) * samples * 4 + i * 4); return result }))
}

const frozenBytes = await readFile(resolve(OUT, 'frozen-inputs.json'))
const frozen = JSON.parse(frozenBytes)
for (const [path, expected] of Object.entries(frozen.sources)) if (sha(await readFile(resolve(REPO, path))) !== expected) throw new Error(`Frozen source changed: ${path}`)
for (const [path, expected] of Object.entries(frozen.inputs)) if (sha(await readFile(resolve(REPO, path))) !== expected) throw new Error(`Frozen input changed: ${path}`)
if (sha(await readFile(resolve(REPO, frozen.model.path))) !== frozen.model.sha256) throw new Error('Frozen model changed')
const manifest = JSON.parse(await readFile(resolve(OUT, 'fixture-manifest.json'), 'utf8'))
if (sha(await readFile(resolve(OUT, 'fixture-manifest.json'))) !== frozen.fixtureManifestSha256) throw new Error('Fixture manifest changed')
await mkdir(AUDIO, { recursive: true })
const { configureShadowRuntime, createShadowSessions, renderCurrentSmartNetV2 } = await import('./aec-shadow-current-smartnet-v2.ts')
configureShadowRuntime(pathToFileURL(resolve(REPO, 'client/node_modules/onnxruntime-web/dist') + '/').href)
const sessions = await createShadowSessions(await readFile(resolve(REPO, frozen.model.path)), await readFile(resolve(REPO, 'client/smartnet-assets/silero-vad-60b7ffa.onnx')))
const rows = [], failures = []
try {
  for (const scene of manifest.scenes) {
    if (scene.captureMode === 'telemetry') { rows.push({ id: scene.id, skipped: 'telemetry-soak-runtime-is-measured-in-browser' }); continue }
    try {
      const metadata = JSON.parse(await readFile(resolve(CAPTURES, `${scene.id}.metadata.json`), 'utf8'))
      const capture = readCapture(await readFile(resolve(CAPTURES, `${scene.id}.capture.f32`)))
      const evidenceJson = JSON.parse(await readFile(resolve(CAPTURES, `${scene.id}.evidence.json`), 'utf8'))
      const evidence = evidenceJson.blocks.slice().sort((a, b) => a.block - b.block)
      const blocks = scene.durationSeconds * 100
      const evidenceOffset = metadata.aecEvidenceOffsetBlocks
      if (!Number.isInteger(evidenceOffset) || evidenceOffset < 0 || evidence.length < evidenceOffset + blocks) throw new Error(`Missing AEC evidence: ${scene.id}`)
      for (let block = 0; block < blocks; block++) {
        const value = evidence[evidenceOffset + block]
        if (value.block !== evidenceOffset + block || typeof value.coldConfirmed !== 'boolean' || typeof value.preciseReturn !== 'boolean' || typeof value.returnAbsent !== 'boolean') throw new Error(`AEC evidence clock mismatch: ${scene.id}/${block}`)
      }
      const offset = metadata.sourceStartFrame - metadata.captureStartFrame
      const rawMic = capture[3].subarray(offset, offset + scene.durationSeconds * 48000)
      const aec = capture[6].subarray(offset + 480, offset + 480 + scene.durationSeconds * 48000)
      const reference = capture[9].subarray(offset, offset + scene.durationSeconds * 48000)
      if (!rawMic.every(Number.isFinite) || !aec.every(Number.isFinite) || !reference.every(Number.isFinite)) throw new Error(`Non-finite sidechain: ${scene.id}`)
      const sidechainEvidence = evidence.slice(evidenceOffset, evidenceOffset + blocks)
      const dry = await renderCurrentSmartNetV2(rawMic, sessions.smartnet, sessions.vad, { aec: rawMic, rawMic, reference, evidence: sidechainEvidence })
      const chain = await renderCurrentSmartNetV2(aec, sessions.smartnet, sessions.vad, { aec, rawMic, reference, evidence: sidechainEvidence })
      const files = {}
      for (const [suffix, samples] of [['baseline', dry.samples], ['candidate', chain.samples]]) {
        const name = `${scene.id}--${suffix}.wav`, bytes = writeWav(samples, 48000)
        await atomicWrite(resolve(AUDIO, name), bytes); files[name] = sha(bytes)
      }
      const { samples: _drySamples, ...dryStats } = dry, { samples: _chainSamples, ...chainStats } = chain
      rows.push({ id: scene.id, skipped: null, files, baseline: dryStats, candidate: chainStats, evidenceBlocks: blocks, sourceOffsetSamples: offset, bridgeSamples: 480, restorationAlignmentSamples: chain.synthesisDelaySamples })
      console.log(json({ id: scene.id, policyBlocks: blocks, dryP95Ms: dry.inferenceP95Ms, chainP95Ms: chain.inferenceP95Ms, restoration: chain.restoration }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failures.push({ id: scene.id, error: message }); rows.push({ id: scene.id, runtimeFailure: message }); console.error(json({ id: scene.id, runtimeFailure: message }))
    }
  }

  const probes = readLifecycleProbes(await readFile(resolve(LIFECYCLE, 'lifecycle-100.probes.f32')))
  const lifecycleRows = []
  for (let index = 0; index < probes.length; index++) {
    const [rawMic, aec] = probes[index], reference = new Float32Array(rawMic.length), evidence = Array.from({ length: rawMic.length / 480 }, () => ({ coldConfirmed: false, preciseReturn: false, returnAbsent: false }))
    const dry = await renderCurrentSmartNetV2(rawMic, sessions.smartnet, sessions.vad, { aec: rawMic, rawMic, reference, evidence })
    const chain = await renderCurrentSmartNetV2(aec, sessions.smartnet, sessions.vad, { aec, rawMic, reference, evidence })
    const comparison = exact(chain.samples, dry.samples)
    lifecycleRows.push({ cycle: index + 1, comparison, baseline: { inferenceP95Ms: dry.inferenceP95Ms, restoration: dry.restoration }, candidate: { inferenceP95Ms: chain.inferenceP95Ms, restoration: chain.restoration } })
    if (index % 10 === 9) console.log(json({ lifecyclePolicyCycles: index + 1 }))
  }
  await atomicWrite(resolve(OUT, 'policy-lifecycle.json'), json({ complete: lifecycleRows.length === 100 && lifecycleRows.every(row => row.comparison.exact), rows: lifecycleRows, failures: lifecycleRows.filter(row => !row.comparison.exact) }))
} finally {
  await sessions.smartnet.release(); await sessions.vad.release()
}
const complete = failures.length === 0 && rows.filter(row => !row.skipped).length === manifest.scenes.filter(scene => scene.captureMode !== 'telemetry').length
const run = { schema: 'aec-browser-shadow-v2-policy-run-v1', experiment: frozen.id, protocolSha256: sha(frozenBytes), complete, rows, failures, modelSha256: frozen.model.sha256, candidateSha256: frozen.candidate.sha256, smartnetPolicySha256: frozen.sources['client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts'], boundary: 'Offline deterministic SmartNet v2 replay of browser-captured 480-sample-aligned AEC/raw-mic/reference sidechains. Target is never read. Browser realtime runtime/soak remains separate.' }
await atomicWrite(resolve(OUT, 'policy-run.json'), json(run))
console.log(json({ complete, scenes: rows.length, failures: failures.length }))
if (!complete) process.exitCode = 2

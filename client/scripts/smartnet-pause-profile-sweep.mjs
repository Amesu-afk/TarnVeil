// Research-only sweep of conservative deep-pause profiles with the pinned Silero VAD.
// Selection rule is frozen here, before any profile is scored:
//   1. A profile is eligible only if every scene keeps siSdrDeltaDb >= -0.05,
//      speechRmsDeltaDb >= -0.05, pausePeakDeltaDb >= -0.2 (a positive delta
//      means the peak got quieter) and has no scene with |siSdrDeltaDb| > 0.01
//      (no changed speech).
//   2. Among eligible profiles, pick the highest median pauseRmsDeltaDb on scenes
//      where the profile actually changed the pause (>= 0.01 dB).
//   3. If the winner does not strictly beat the existing QA 24 dB profile, keep
//      the existing profile and report NO CHANGE.
// This is not a physical listening acceptance and does not modify production.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import * as ort from 'onnxruntime-web/wasm'
import { readWav } from './wav.mjs'
import { applyGate, loadAuxiliaryScene, oracleSpeech, measure } from './pause-gate-ab.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exit(child.status ?? 1)
}
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const client = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { SmartNetVadResampler, SMARTNET_VAD_FILTER_DELAY_SAMPLES } = await import('../src/lib/audio/smartnetVadResampler.ts')
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
for (const key of ['--corpus', '--traces', '--vad-model', '--out']) if (!args.get(key)) throw new Error(`Missing ${key}`)
const corpusPath = resolve(args.get('--corpus'))
const tracePath = resolve(args.get('--traces'))
const vadModelPath = resolve(args.get('--vad-model'))
const outPath = resolve(args.get('--out'))
const corpusBytes = await readFile(corpusPath)
const traceBytes = await readFile(tracePath)
const vadBytes = await readFile(vadModelPath)
const corpus = JSON.parse(corpusBytes.toString('utf8'))
const traces = JSON.parse(traceBytes.toString('utf8'))
const corpusSha256 = createHash('sha256').update(corpusBytes).digest('hex')
const tracesSha256 = createHash('sha256').update(traceBytes).digest('hex')
const vadSha256 = createHash('sha256').update(vadBytes).digest('hex')
if (traces.corpusSha256 !== corpusSha256) throw new Error('Trace/corpus SHA mismatch')
if (vadSha256 !== '1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3') throw new Error('Unexpected Silero VAD hash')
const modelPath = resolve(traces.model)
const modelBytes = await readFile(modelPath)
const modelSha256 = createHash('sha256').update(modelBytes).digest('hex')
if (modelSha256 !== traces.modelSha256) throw new Error('Current model does not match traces')

const profiles = {
  base: null,
  p20: { floorDb: 20, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
  p22: { floorDb: 22, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
  p24: { floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
  p24f4: { floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 4 },
  p24s2: { floorDb: 24, lowShelfDb: 2, lowShelfHz: 500, afterFrames: 6 },
  p26: { floorDb: 26, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
}
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

ort.env.wasm.wasmPaths = pathToFileURL(resolve(client, 'node_modules/onnxruntime-web/dist') + '/').href
ort.env.wasm.numThreads = 1
ort.env.wasm.logLevel = 'error'
const session = await ort.InferenceSession.create(vadBytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
const zeroInput = () => ({
  input: new ort.Tensor('float32', new Float32Array(576), [1, 576]),
  state: new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]),
  sr: new ort.Tensor('int64', new BigInt64Array([16000n]), []),
})
for (let i = 0; i < 3; i++) await session.run(zeroInput())
async function runVad(samples) {
  const resampler = new SmartNetVadResampler()
  const whole = Math.floor(SMARTNET_VAD_FILTER_DELAY_SAMPLES / 3)
  const phase = SMARTNET_VAD_FILTER_DELAY_SAMPLES % 3
  let previous = new Float32Array(512), current = new Float32Array(512), pending = null
  let state = new Float32Array(256), context = new Float32Array(64)
  const results = []
  const blocks = Math.floor(samples.length / 1536)
  for (let sequence = 0; sequence < blocks; sequence++) {
    const block = samples.subarray(sequence * 1536, (sequence + 1) * 1536)
    if (!block.every(Number.isFinite)) throw new Error('Non-finite VAD input')
    resampler.process(block, current, phase)
    if (pending !== null) {
      const classified = new Float32Array(512)
      for (let i = 0; i < 512; i++) {
        const at = i + whole
        classified[i] = at < 512 ? previous[at] : current[at - 512]
      }
      const input = new Float32Array(576)
      input.set(context)
      for (let i = 0; i < 512; i++) input[64 + i] = Math.max(-1, Math.min(1, classified[i] * 8))
      const output = await session.run({
        input: new ort.Tensor('float32', input, [1, 576]),
        state: new ort.Tensor('float32', state, [2, 1, 128]),
        sr: new ort.Tensor('int64', new BigInt64Array([16000n]), []),
      })
      const probability = Number(output[session.outputNames[0]].data[0])
      const updated = output[session.outputNames[1]].data
      if (!Number.isFinite(probability) || probability < 0 || probability > 1
        || !(updated instanceof Float32Array) || updated.length !== 256 || !updated.every(Number.isFinite)) {
        throw new Error('Invalid Silero VAD output')
      }
      results.push(probability >= .5)
      state = new Float32Array(updated)
      context = input.slice(-64)
    }
    const spare = previous; previous = current; current = spare
    pending = sequence
  }
  return results
}

const rows = []
try {
  for (const scene of corpus.scenes) {
    const input = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-input.wav`)))
    const clean = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-clean.wav`)))
    const model = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-model.wav`)))
    if (input.sampleRate !== 48_000 || clean.sampleRate !== 48_000 || model.sampleRate !== 48_000
      || input.samples.length !== clean.samples.length || model.samples.length !== clean.samples.length) {
      throw new Error(`Invalid aligned scene: ${scene.name}`)
    }
    const auxiliary = loadAuxiliaryScene(traces, scene.name)
    const vadSpeech = await runVad(input.samples)
    const oracle = oracleSpeech(clean.samples)
    const baseMetrics = measure(clean.samples, (await applyGate(model.samples, auxiliary.frames.map(frame => frame[0]), vadSpeech, null)).output, oracle)
    const profilesForScene = {}
    for (const [name, profile] of Object.entries(profiles)) {
      if (!profile) continue
      const output = (await applyGate(model.samples, auxiliary.frames.map(frame => frame[0]), vadSpeech, profile)).output
      const m = measure(clean.samples, output, oracle)
      profilesForScene[name] = {
        pauseRmsDeltaDb: +(baseMetrics.pauseRmsDb - m.pauseRmsDb).toFixed(3),
        pausePeakDeltaDb: +(baseMetrics.pausePeakDbfs - m.pausePeakDbfs).toFixed(3),
        siSdrDeltaDb: +(m.siSdrDb - baseMetrics.siSdrDb).toFixed(3),
        speechRmsDeltaDb: +(m.speechRmsDb - baseMetrics.speechRmsDb).toFixed(3),
      }
    }
    rows.push({ scene: scene.name, kind: scene.kind, vadSpeechFrames: vadSpeech.filter(Boolean).length, oracleSpeechFrames: oracle.filter(Boolean).length, profiles: profilesForScene })
    if (rows.length % 10 === 0) console.log(JSON.stringify({ scenes: rows.length }))
  }
} finally {
  await session.release()
}

const summary = {}
for (const name of Object.keys(profiles)) {
  if (name === 'base') continue
  const values = rows.map(row => row.profiles[name])
  const changed = values.filter(value => value.pauseRmsDeltaDb > .01)
  const eligible = values.every(value => value.siSdrDeltaDb >= -0.05 && value.speechRmsDeltaDb >= -0.05
    && value.pausePeakDeltaDb >= -0.2 && Math.abs(value.siSdrDeltaDb) <= .01)
  summary[name] = {
    eligible,
    changedPauseScenes: changed.length,
    medianPauseRmsDeltaDbOnChanged: changed.length ? +median(changed.map(value => value.pauseRmsDeltaDb)).toFixed(3) : 0,
    medianPausePeakDeltaDb: +median(values.map(value => value.pausePeakDeltaDb)).toFixed(3),
    worstSiSdrDeltaDb: Math.min(...values.map(value => value.siSdrDeltaDb)),
    worstSpeechRmsDeltaDb: Math.min(...values.map(value => value.speechRmsDeltaDb)),
  }
}
const candidates = Object.entries(summary).filter(([, value]) => value.eligible && value.changedPauseScenes > 0)
candidates.sort((a, b) => b[1].medianPauseRmsDeltaDbOnChanged - a[1].medianPauseRmsDeltaDbOnChanged || a[0].localeCompare(b[0]))
const winner = candidates[0]?.[0] ?? null
const decision = winner && winner !== 'p24' && summary[winner].medianPauseRmsDeltaDbOnChanged > summary.p24.medianPauseRmsDeltaDbOnChanged ? 'ADOPT-CANDIDATE' : 'NO-CHANGE'
const report = {
  schema: 'smartnet-pause-profile-sweep-v1',
  createdAtUtc: new Date().toISOString(),
  researchOnly: true,
  productionModified: false,
  corpus: corpusPath, corpusSha256, traces: tracePath, tracesSha256,
  model: modelPath, modelSha256, vadModel: vadModelPath, vadModelSha256: vadSha256,
  selectionRule: 'Frozen in script header before inference: eligibility on speech/peak, then max median pause RMS delta on changed scenes; keep p24 unless strictly beaten.',
  profiles, summary, decision, winner,
  boundary: 'Offline SmartNet neural output plus real pinned Silero VAD and the same resampler/lookahead as the browser. No live call, physical microphone or listening acceptance.',
  scenes: rows,
}
await mkdir(dirname(outPath), { recursive: true })
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({ out: outPath, decision, winner, summary }, null, 2))

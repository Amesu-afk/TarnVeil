// Offline QA of the 18/24 dB pause profiles with the real pinned Silero VAD.
// This is not the oracle-VAD pause-gate A/B and is not a physical call test.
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
  try { return next(specifier, context) } catch (error) {
    if (!specifier.startsWith('.')) throw error
    return next(`${specifier}.ts`, context)
  }
} })

const client = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { SmartNetVadResampler, SMARTNET_VAD_FILTER_DELAY_SAMPLES } = await import('../src/lib/audio/smartnetVadResampler.ts')
const args = new Map()
const scenes = []
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1]
  if (key === '--scene') scenes.push(value)
  else args.set(key, value)
}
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
if (!Array.isArray(corpus.scenes) || !Array.isArray(traces.scenes)) throw new Error('Invalid corpus/traces')
const modelPath = resolve(traces.model)
const modelBytes = await readFile(modelPath)
const modelSha256 = createHash('sha256').update(modelBytes).digest('hex')
if (modelSha256 !== traces.modelSha256) throw new Error('Current model does not match traces')
const contractPath = modelPath.replace(/\.onnx$/i, '.json')
const contractBytes = await readFile(contractPath)
const contract = JSON.parse(contractBytes.toString('utf8'))
if (contract.sha256 !== modelSha256) throw new Error('Model sidecar SHA mismatch')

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

const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return null
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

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
      results.push({ sequence: pending, probability })
      state = new Float32Array(updated)
      context = input.slice(-64)
    }
    const spare = previous; previous = current; current = spare
    pending = sequence
  }
  return results
}

const selected = new Set(scenes)
const rows = []
try {
  for (const scene of corpus.scenes) {
    if (selected.size && !selected.has(scene.name)) continue
    const inputBytes = await readFile(resolve(dirname(corpusPath), `${scene.name}-input.wav`))
    const cleanBytes = await readFile(resolve(dirname(corpusPath), `${scene.name}-clean.wav`))
    const modelBytes = await readFile(resolve(dirname(corpusPath), `${scene.name}-model.wav`))
    const input = readWav(inputBytes), clean = readWav(cleanBytes), model = readWav(modelBytes)
    if (input.sampleRate !== 48_000 || clean.sampleRate !== 48_000 || model.sampleRate !== 48_000
      || input.samples.length !== clean.samples.length || model.samples.length !== clean.samples.length) {
      throw new Error(`Invalid aligned scene: ${scene.name}`)
    }
    const trace = traces.scenes.find(item => item.scene === scene.name || item.name === scene.name)
    if (!trace) throw new Error(`Missing trace: ${scene.name}`)
    if (trace.inputSha256 !== createHash('sha256').update(inputBytes).digest('hex')
      || trace.cleanSha256 !== createHash('sha256').update(cleanBytes).digest('hex')) {
      throw new Error(`Trace audio hash mismatch: ${scene.name}`)
    }
    const auxiliary = loadAuxiliaryScene(traces, scene.name)
    const vad = await runVad(input.samples)
    const vadSpeech = vad.map(item => item.probability >= .5)
    const oracle = oracleSpeech(clean.samples)
    const base = await applyGate(model.samples, auxiliary.frames.map(frame => frame[0]), vadSpeech, null)
    const qa = await applyGate(model.samples, auxiliary.frames.map(frame => frame[0]), vadSpeech, {
      floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6,
    })
    const baseMetrics = measure(clean.samples, base.output, oracle)
    const qaMetrics = measure(clean.samples, qa.output, oracle)
    const compared = Math.min(vadSpeech.length, oracle.length)
    let disagreements = 0
    for (let i = 0; i < compared; i++) if (vadSpeech[i] !== oracle[i]) disagreements++
    rows.push({
      scene: scene.name,
      kind: scene.kind,
      clickEvents: scene.hints?.length ?? 0,
      vadFrames: vad.length,
      vadSpeechFrames: vadSpeech.filter(Boolean).length,
      oracleSpeechFrames: oracle.filter(Boolean).length,
      vadOracleDisagreementRate: compared ? +(disagreements / compared).toFixed(6) : null,
      vadProbabilities: vad.map(item => +item.probability.toFixed(6)),
      base: { ...baseMetrics, gate: base.stats },
      qa24: { ...qaMetrics, gate: qa.stats },
      qaVsBase: {
        pauseRmsDeltaDb: +(baseMetrics.pauseRmsDb - qaMetrics.pauseRmsDb).toFixed(2),
        pausePeakDeltaDb: +(baseMetrics.pausePeakDbfs - qaMetrics.pausePeakDbfs).toFixed(2),
        siSdrDeltaDb: +(qaMetrics.siSdrDb - baseMetrics.siSdrDb).toFixed(2),
        speechRmsDeltaDb: +(qaMetrics.speechRmsDb - baseMetrics.speechRmsDb).toFixed(2),
      },
    })
  }
} finally {
  await session.release()
}
if (selected.size && rows.length !== selected.size) throw new Error('One or more --scene names were not found')
const report = {
  schema: 'smartnet-real-vad-pause-qa-v1',
  corpus: corpusPath,
  corpusSha256,
  traces: tracePath,
  tracesSha256,
  model: modelPath,
  modelSha256,
  contractPath,
  contractSha256: createHash('sha256').update(contractBytes).digest('hex'),
  vadModel: vadModelPath,
  vadModelSha256: vadSha256,
  profiles: { base: { floorDb: 18 }, qa24: { floorDb: 24, lowShelfDb: 0, afterFrames: 6 } },
  summary: {
    scenes: rows.length,
    medianVadOracleDisagreementRate: median(rows.map(row => row.vadOracleDisagreementRate)),
    medianQaVsBasePauseRmsDeltaDb: median(rows.map(row => row.qaVsBase.pauseRmsDeltaDb)),
    medianQaVsBasePausePeakDeltaDb: median(rows.map(row => row.qaVsBase.pausePeakDeltaDb)),
    worstQaVsBaseSiSdrDeltaDb: rows.length ? Math.min(...rows.map(row => row.qaVsBase.siSdrDeltaDb)) : null,
    changedPauseScenes: rows.filter(row => Math.abs(row.qaVsBase.pauseRmsDeltaDb) > .01).length,
    speechChangedScenes: rows.filter(row => Math.abs(row.qaVsBase.siSdrDeltaDb) > .01).length,
  },
  boundary: 'Offline current SmartNet neural output plus real pinned Silero VAD and current anti-alias resampler/lookahead. Metrics use clean-reference oracle speech regions. No browser scheduling, AEC, codec, network, physical microphone or listening acceptance.',
  scenes: rows,
}
await mkdir(dirname(outPath), { recursive: true })
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({ out: outPath, summary: report.summary }, null, 2))

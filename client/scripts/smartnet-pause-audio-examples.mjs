// Render listening examples from the EXISTING development corpus. No new voice
// recording is made. Profiles are applied to the frozen SmartNet neural output
// with the pinned Silero VAD and the same resampler/lookahead as the browser.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import * as ort from 'onnxruntime-web/wasm'
import { readWav, writeWav } from './wav.mjs'
import { applyGate, loadAuxiliaryScene } from './pause-gate-ab.mjs'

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
const scenes = []
for (let i = 2; i < process.argv.length; i += 2) {
  if (process.argv[i] === '--scene') scenes.push(process.argv[i + 1])
  else args.set(process.argv[i], process.argv[i + 1])
}
for (const key of ['--corpus', '--traces', '--vad-model', '--out']) if (!args.get(key)) throw new Error(`Missing ${key}`)
const corpusPath = resolve(args.get('--corpus'))
const tracePath = resolve(args.get('--traces'))
const vadModelPath = resolve(args.get('--vad-model'))
const outPath = resolve(args.get('--out'))
await mkdir(outPath, { recursive: true })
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
if (createHash('sha256').update(await readFile(modelPath)).digest('hex') !== traces.modelSha256) throw new Error('Model hash mismatch')

const profiles = {
  18: null,
  24: { floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
  26: { floorDb: 26, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
}
const selected = new Set(scenes)
if (!selected.size) throw new Error('At least one --scene is required')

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
  const result = []
  const blocks = Math.floor(samples.length / 1536)
  for (let sequence = 0; sequence < blocks; sequence++) {
    const block = samples.subarray(sequence * 1536, (sequence + 1) * 1536)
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
      result.push(probability >= .5)
      state = new Float32Array(output[session.outputNames[1]].data)
      context = input.slice(-64)
    }
    const spare = previous; previous = current; current = spare
    pending = sequence
  }
  return result
}

const rows = []
try {
  for (const scene of corpus.scenes) {
    if (!selected.has(scene.name)) continue
    const model = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-model.wav`)))
    const input = readWav(await readFile(resolve(dirname(corpusPath), `${scene.name}-input.wav`)))
    if (model.sampleRate !== 48_000 || input.sampleRate !== 48_000) throw new Error(`Bad sample rate: ${scene.name}`)
    const auxiliary = loadAuxiliaryScene(traces, scene.name)
    const vadSpeech = await runVad(input.samples)
    const files = {}
    for (const [name, profile] of Object.entries(profiles)) {
      const output = (await applyGate(model.samples, auxiliary.frames.map(frame => frame[0]), vadSpeech, profile)).output
      const bytes = writeWav(output, 48_000)
      const file = `${scene.name}--${name}.wav`
      await writeFile(resolve(outPath, file), bytes)
      files[name] = { file, sha256: createHash('sha256').update(bytes).digest('hex') }
    }
    rows.push({ scene: scene.name, kind: scene.kind, seconds: +(model.samples.length / 48_000).toFixed(2), files })
    console.log(JSON.stringify(rows.at(-1)))
  }
} finally {
  await session.release()
}
if (rows.length !== selected.size) throw new Error('One or more scenes were not found')
const report = {
  schema: 'smartnet-pause-audio-examples-v1',
  researchOnly: true,
  newVoiceRecording: false,
  source: { corpus: corpusPath, corpusSha256, traces: tracePath, tracesSha256, model: modelPath, vadModel: vadModelPath, vadModelSha256: vadSha256 },
  profiles,
  scenes: rows,
  note: 'Rendered from the existing development corpus. Listening is for QA only; it is not a production decision.',
}
await writeFile(resolve(outPath, 'manifest.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({ out: outPath, scenes: rows.length }))

// Reproducible isolated quality comparison using the production STFT and WASM.
// node scripts/smartnet-quality-audit.mjs --cases cases.json --model candidate.onnx --out results
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ort from 'onnxruntime-web/wasm'
import { readWav, writeWav } from './wav.mjs'
import { measureQuality } from './smartnet-quality-metrics.mjs'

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
const { SmartNetMultiresStft, SMARTNET_SUBFRAME_DELAY } = await import('../src/lib/audio/smartnetDsp.ts')
const args = new Map()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1])
for (const key of ['--cases', '--model', '--out']) if (!args.get(key)) throw new Error(`Missing ${key}`)
const modelPath = resolve(args.get('--model'))
const casesPath = resolve(args.get('--cases'))
const outputDir = resolve(args.get('--out'))
const cases = JSON.parse(await readFile(casesPath, 'utf8'))
const levels = (args.get('--levels') ?? '0,15,30').split(',').map(Number)
if (!Array.isArray(cases.cases) || !cases.cases.length || levels.some(x => !Number.isFinite(x) || x < 0 || x > 60)) throw new Error('Invalid cases or attenuation levels')
const ids = new Set()
for (const scene of cases.cases) {
  if (!/^[a-zA-Z0-9_-]+$/.test(scene.id) || ids.has(scene.id)) throw new Error('Case IDs must be unique and safe filenames')
  ids.add(scene.id)
}
const percentile = (values, fraction) => {
  values.sort((a, b) => a - b)
  return values[Math.floor((values.length - 1) * fraction)] ?? null
}
const model = await readFile(modelPath)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const identity = {
  modelSha256: digest(model),
  casesSha256: digest(await readFile(casesPath)),
  dspSha256: digest(await readFile(resolve(client, 'src/lib/audio/smartnetDsp.ts'))),
  metricsSha256: digest(await readFile(resolve(client, 'scripts/smartnet-quality-metrics.mjs'))),
  levels,
}
await mkdir(outputDir, { recursive: true })
const progressPath = resolve(outputDir, 'progress.json')
let saved = { identity, rows: [] }
if (args.get('--resume') === 'true') {
  try { saved = JSON.parse(await readFile(progressPath, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (JSON.stringify(saved.identity) !== JSON.stringify(identity)) throw new Error('Cannot resume changed model, cases, DSP, metrics or levels')
}
const completed = new Map(saved.rows.map(row => [row.id, row]))
const expectedIds = new Set(levels.flatMap(level => cases.cases.map(scene => `${scene.id}-${level}`)))
if (completed.size !== saved.rows.length || [...completed.keys()].some(id => !expectedIds.has(id))) throw new Error('Invalid resumed cases')
ort.env.wasm.wasmPaths = pathToFileURL(resolve(client, 'node_modules/onnxruntime-web/dist') + '/').href
ort.env.wasm.numThreads = 1
ort.env.logLevel = 'error'
const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
if (!session.inputNames.includes('fine_spectrum')) throw new Error('This audit requires the current subframe SmartNet contract')
const meta = session.inputMetadata[session.inputNames.indexOf('hidden')]
const hiddenWidth = meta.shape.at(-1)
if (typeof hiddenWidth !== 'number' || hiddenWidth <= 0) throw new Error('Model must declare its recurrent width')
const rows = []
try {
  await mkdir(outputDir, { recursive: true })
  for (const attenuation of levels) for (const scene of cases.cases) {
    const sourcePath = resolve(dirname(casesPath), scene.input), referencePath = resolve(dirname(casesPath), scene.target)
    const sourceBytes = await readFile(sourcePath), referenceBytes = await readFile(referencePath)
    const source = readWav(sourceBytes), reference = readWav(referenceBytes)
    if (source.sampleRate !== 48000 || reference.sampleRate !== 48000 || source.samples.length !== reference.samples.length || !source.samples.every(Number.isFinite) || !reference.samples.every(Number.isFinite)) throw new Error(`Invalid aligned 48k case: ${scene.id}`)
    const level = 10 ** (-attenuation / 20), input = source.samples.map(x => x * level), target = reference.samples.map(x => x * level)
    const id = `${scene.id}-${attenuation}`
    const done = completed.get(id)
    if (done) {
      const bytes = await readFile(resolve(outputDir, `${id}.wav`))
      const wave = readWav(bytes)
      if (digest(sourceBytes) !== done.inputSha256 || digest(referenceBytes) !== done.targetSha256
          || digest(bytes) !== done.outputSha256 || wave.sampleRate !== 48000
          || wave.samples.length !== input.length || !wave.samples.every(Number.isFinite)) throw new Error(`Invalid resumed output: ${id}`)
      rows.push(done)
      console.log(JSON.stringify({ id, resumed: true }))
      continue
    }
    const framer = new SmartNetMultiresStft(), spectrum = new Float32Array(1026), fine = new Float32Array(1028), result = new Float32Array(Math.ceil(input.length / 480) * 480)
    let hidden = new Float32Array(hiddenWidth), previous = new Float32Array(513)
    const times = []
    for (let at = 0; at < input.length; at += 480) {
      const block = new Float32Array(480); block.set(input.subarray(at, at + 480)); framer.analyze(block, spectrum, fine)
      const started = performance.now()
      const output = await session.run({ spectrum: new ort.Tensor('float32', spectrum, [1, 1, 513, 2]), fine_spectrum: new ort.Tensor('float32', fine, [1, 1, 2, 257, 2]), hidden: new ort.Tensor('float32', hidden, [1, 1, hiddenWidth]), previous_log_magnitude: new ort.Tensor('float32', previous, [1, 513]) })
      times.push(performance.now() - started)
      hidden = output.hidden_out.data; previous = output.log_magnitude_out.data
      if (hidden.length !== hiddenWidth || previous.length !== 513 || output.enhanced.data.length !== 1028 || ![hidden, previous, output.enhanced.data].every(x => x instanceof Float32Array && x.every(Number.isFinite))) throw new Error(`Invalid model output: ${scene.id}`)
      const audio = new Float32Array(480); framer.synthesize(output.enhanced.data, audio); result.set(audio, at)
    }
    if (!result.every(Number.isFinite)) throw new Error(`Nonfinite audio: ${scene.id}`)
    const row = { id, scene: scene.id, split: scene.split ?? 'unspecified', kind: scene.kind, attenuation, inputSha256: createHash('sha256').update(sourceBytes).digest('hex'), targetSha256: createHash('sha256').update(referenceBytes).digest('hex'), ...measureQuality(input, result, target, level, SMARTNET_SUBFRAME_DELAY), peak: result.reduce((max, x) => Math.max(max, Math.abs(x)), 0), inferenceP50: percentile(times, .5), inferenceP95: percentile(times, .95) }
    const outputBytes = writeWav(result.subarray(0, input.length), 48000)
    row.outputSha256 = digest(outputBytes)
    rows.push(row)
    await writeFile(resolve(outputDir, `${id}.wav`), outputBytes)
    completed.set(id, row)
    await writeFile(`${progressPath}.tmp`, JSON.stringify({ identity, rows: [...completed.values()] }, null, 2))
    await rename(`${progressPath}.tmp`, progressPath)
    console.log(JSON.stringify(row))
  }
  await writeFile(resolve(outputDir, 'results.json'), JSON.stringify({ model: modelPath, modelSha256: createHash('sha256').update(model).digest('hex'), delaySamples: SMARTNET_SUBFRAME_DELAY, boundary: 'Isolated production STFT and WASM inference; no live microphone, Worklet scheduling, network or subjective listening', rows }, null, 2))
} finally { await session.release() }

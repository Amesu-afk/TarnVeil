// A/B the confident deep-pause envelope offline, against the same corpus the
// click work used. The model output is already produced by smartnet-offline.mjs;
// this script only re-applies the pause gate, so the neural stage is identical
// in both arms. Speech evidence is the model's own auxiliary head (exact) plus
// an oracle VAD from the clean reference (the corpus has one). That isolates the
// gate's DSP effect; it is not a substitute for a physical call.
//
// Usage:
//   node scripts/pause-gate-ab.mjs --input out.wav --clean clean.wav \
//     --probabilities out.probs.json --out-dir dir --label breath
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readWav, writeWav } from './wav.mjs'

if (process.features.typescript !== 'transform') {
  const again = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: 'inherit' },
  )
  process.exit(again.status ?? 1)
}

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = resolve(HERE, '..')
const { SmartNetPauseProtection } = await import(
  pathToFileURL(resolve(CLIENT, 'src', 'lib', 'audio', 'smartnetPauseProtection.ts')).href
)

function parseArgs(argv) {
  const out = { floorDb: 30, shelfDb: 6, shelfHz: 500, afterFrames: 6 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (!next || next.startsWith('--')) throw new Error(`нужно значение ${arg}`)
      return next
    }
    if (arg === '--input') out.input = value()
    else if (arg === '--clean') out.clean = value()
    else if (arg === '--probabilities') out.probabilities = value()
    else if (arg === '--out-dir') out.outDir = value()
    else if (arg === '--label') out.label = value()
    else if (arg === '--floor-db') out.floorDb = Number(value())
    else if (arg === '--shelf-db') out.shelfDb = Number(value())
    else if (arg === '--shelf-hz') out.shelfHz = Number(value())
    else if (arg === '--after-frames') out.afterFrames = Number(value())
    else throw new Error(`неизвестный параметр ${arg}`)
  }
  for (const key of ['input', 'clean', 'probabilities', 'outDir', 'label']) {
    if (!out[key]) throw new Error(`не задан --${key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`)
  }
  return out
}

const frameRms = (samples, start, length) => {
  let sum = 0
  for (let i = start; i < Math.min(start + length, samples.length); i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / Math.max(1, Math.min(length, samples.length - start)))
}
const db = value => 20 * Math.log10(Math.max(value, 1e-12))

// Oracle VAD from the clean reference: a frame is speech when its RMS clears a
// floor derived from both the quiet and the loud parts of this same take.
function oracleSpeech(clean) {
  const frame = 1536
  const frames = Math.floor(clean.length / frame)
  const levels = []
  for (let i = 0; i < frames; i++) levels.push(frameRms(clean, i * frame, frame))
  const sorted = [...levels].sort((a, b) => a - b)
  const quiet = sorted[Math.floor(sorted.length * 0.1)] ?? 0
  const loud = sorted[Math.floor(sorted.length * 0.9)] ?? 0
  const threshold = Math.max(0.0015, quiet * 2.5, loud * 0.03)
  return levels.map(level => level >= threshold)
}

function applyGate(input, probabilities, speech, options) {
  const gate = options ? new SmartNetPauseProtection(.5, false, true, true, options)
    : new SmartNetPauseProtection(.5, false, true, true)
  // Feed evidence in source order. Iterating all classifier hops first and all
  // VAD frames second would let the last frame's state rewrite the whole take.
  let vadFed = 0
  for (let sequence = 0; sequence < probabilities.length; sequence++) {
    const through = sequence * 480 + 448
    while (vadFed < speech.length && vadFed * 1536 <= through) {
      gate.observeVad(speech[vadFed] ? 1 : 0, vadFed)
      vadFed++
    }
    gate.observeSmartNet(probabilities[sequence] ?? 0, sequence)
  }
  while (vadFed < speech.length) {
    gate.observeVad(speech[vadFed] ? 1 : 0, vadFed)
    vadFed++
  }
  const output = new Float32Array(input.length)
  const block = 480
  for (let at = 0; at < input.length; at += block) {
    const length = Math.min(block, input.length - at)
    gate.render(input.subarray(at, at + length), output.subarray(at, at + length), at)
  }
  return { output, stats: gate.stats() }
}

function measure(reference, estimate, speech) {
  const frame = 1536
  const frames = Math.floor(reference.length / frame)
  // A sample counts as a pause only when no speech frame is within ±14 frames:
  // this removes the gate's 320 ms tail and the 5 ms fades from the metric.
  const pauseFrame = speech.map((isSpeech, index) => {
    if (isSpeech) return false
    for (let at = Math.max(0, index - 14); at <= Math.min(speech.length - 1, index + 14); at++) {
      if (speech[at]) return false
    }
    return true
  })
  let pauseCount = 0, pauseEnergy = 0, pausePeak = 0
  let speechCount = 0, speechEnergy = 0
  let refEnergy = 0, cross = 0
  for (let i = 0; i < reference.length; i++) {
    const frameIndex = Math.floor(i / frame)
    const value = estimate[i] ?? 0
    if (pauseFrame[frameIndex]) {
      pauseCount++
      pauseEnergy += value * value
      pausePeak = Math.max(pausePeak, Math.abs(value))
    } else if (speech[frameIndex]) {
      speechCount++
      speechEnergy += value * value
      const ref = reference[i] ?? 0
      refEnergy += ref * ref
      cross += ref * value
    }
  }
  const alpha = refEnergy > 1e-20 ? cross / refEnergy : 0
  let error = 0
  for (let i = 0; i < reference.length; i++) {
    if (!speech[Math.floor(i / frame)]) continue
    const diff = (estimate[i] ?? 0) - alpha * (reference[i] ?? 0)
    error += diff * diff
  }
  return {
    frames: frames,
    pauseSamples: pauseCount,
    pauseRmsDb: +db(Math.sqrt(pauseEnergy / Math.max(1, pauseCount))).toFixed(2),
    pausePeakDbfs: +db(pausePeak).toFixed(2),
    speechRmsDb: +db(Math.sqrt(speechEnergy / Math.max(1, speechCount))).toFixed(2),
    speechScale: +alpha.toFixed(4),
    siSdrDb: +(10 * Math.log10(Math.max(alpha * alpha * refEnergy, 1e-20) / Math.max(error, 1e-20))).toFixed(2),
  }
}

const args = parseArgs(process.argv.slice(2))
const production = readWav(await readFile(args.input))
const clean = readWav(await readFile(args.clean))
const probabilityFile = JSON.parse(await readFile(args.probabilities, 'utf8'))
if (production.sampleRate !== 48_000 || clean.sampleRate !== 48_000) throw new Error('нужен 48 kHz')
if (probabilityFile.hop !== 480) throw new Error('ожидались вероятности с шагом 480')
const probabilities = probabilityFile.probabilities
const speech = oracleSpeech(clean.samples)
const length = Math.min(production.samples.length, clean.samples.length)
const input = production.samples.subarray(0, length)

const base = applyGate(input, probabilities, speech, null)
const deep = applyGate(input, probabilities, speech, {
  floorDb: args.floorDb, lowShelfDb: args.shelfDb, lowShelfHz: args.shelfHz, afterFrames: args.afterFrames,
})
await mkdir(args.outDir, { recursive: true })
const basePath = join(args.outDir, `${args.label}-base.wav`)
const deepPath = join(args.outDir, `${args.label}-deep.wav`)
await writeFile(basePath, writeWav(base.output, 48_000))
await writeFile(deepPath, writeWav(deep.output, 48_000))

const result = {
  label: args.label,
  seconds: +(length / 48_000).toFixed(2),
  oracleSpeechFrames: speech.filter(Boolean).length,
  profile: { floorDb: args.floorDb, lowShelfDb: args.shelfDb, lowShelfHz: args.shelfHz, afterFrames: args.afterFrames },
  production: measure(clean.samples.subarray(0, length), input, speech),
  base: { ...measure(clean.samples.subarray(0, length), base.output, speech), gate: base.stats },
  deep: { ...measure(clean.samples.subarray(0, length), deep.output, speech), gate: deep.stats },
  pauseDeltaDb: +(measure(clean.samples.subarray(0, length), deep.output, speech).pauseRmsDb
    - measure(clean.samples.subarray(0, length), base.output, speech).pauseRmsDb).toFixed(2),
  outputs: { basePath, deepPath },
}
console.log(JSON.stringify(result, null, 2))

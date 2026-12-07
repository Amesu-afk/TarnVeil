// Offline A/B of the pause gate on an existing SmartNet neural-stage output.
// The neural stage is identical in every arm; only pause evidence/envelope changes.
//
// Arms (predeclared):
//   base: historical 18 dB floor
//   qa:   24 dB floor, no low shelf, six negative classifier hops
//   veto: qa + offline boundary-confirmed transient veto for 3-6 hop speech bursts
//
// Usage with a full smartnet-aux-audit trace:
//   node scripts/pause-gate-ab.mjs --input scene-model.wav --clean scene-clean.wav \
//     --probabilities aux-traces.json --scene scene --out-dir dir --label scene
//
// Legacy speech-only smartnet-offline probability files remain readable, but
// cannot produce the veto arm and are marked unavailable in the report.
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readWav, writeWav } from './wav.mjs'
import {
  labelShortSpeechBursts, SMARTNET_AUX_HOP, TRANSIENT_VETO_PROFILE,
  vetoTransientSpeechBursts,
} from './transient-veto.mjs'
import { comparePauseGateArms, evaluateConservativeGate } from './pause-gate-metrics.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = resolve(HERE, '..')
let SmartNetPauseProtection = null
async function loadPauseProtection() {
  if (!SmartNetPauseProtection) ({ SmartNetPauseProtection } = await import(
    pathToFileURL(resolve(CLIENT, 'src', 'lib', 'audio', 'smartnetPauseProtection.ts')).href
  ))
}

const QA_PROFILE = Object.freeze({ floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 })

function parseArgs(argv) {
  const out = {}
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
    else if (arg === '--scene') out.scene = value()
    else if (arg === '--report') out.report = value()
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
export function oracleSpeech(clean) {
  const frame = 1536
  const frames = Math.floor(clean.length / frame)
  const levels = []
  for (let i = 0; i < frames; i++) levels.push(frameRms(clean, i * frame, frame))
  const sorted = [...levels].sort((a, b) => a - b)
  const quiet = sorted[Math.floor(sorted.length * .1)] ?? 0
  const loud = sorted[Math.floor(sorted.length * .9)] ?? 0
  const threshold = Math.max(.0015, quiet * 2.5, loud * .03)
  return levels.map(level => level >= threshold)
}

export async function applyGate(input, probabilities, speech, options) {
  await loadPauseProtection()
  const gate = options ? new SmartNetPauseProtection(.5, false, true, true, options)
    : new SmartNetPauseProtection(.5, false, true, true)
  // Feed evidence in source order. Iterating all classifier hops first and all
  // VAD frames second would let the last frame's state rewrite the whole take.
  let vadFed = 0
  for (let sequence = 0; sequence < probabilities.length; sequence++) {
    const through = sequence * SMARTNET_AUX_HOP + 448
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

export function measure(reference, estimate, speech) {
  const frame = 1536
  const frames = Math.floor(reference.length / frame)
  // A sample counts as a pause only when no speech frame is within +/-14 frames:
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
    frames,
    pauseSamples: pauseCount,
    pauseRmsDb: +db(Math.sqrt(pauseEnergy / Math.max(1, pauseCount))).toFixed(2),
    pausePeakDbfs: +db(pausePeak).toFixed(2),
    speechRmsDb: +db(Math.sqrt(speechEnergy / Math.max(1, speechCount))).toFixed(2),
    speechScale: +alpha.toFixed(4),
    siSdrDb: +(10 * Math.log10(Math.max(alpha * alpha * refEnergy, 1e-20) / Math.max(error, 1e-20))).toFixed(2),
  }
}

function fallbackLabels(clean, frames, hints) {
  const peaks = []
  for (let at = 0; at < clean.length; at += SMARTNET_AUX_HOP) {
    let peak = 0
    for (let i = at; i < Math.min(at + SMARTNET_AUX_HOP, clean.length); i++) peak = Math.max(peak, Math.abs(clean[i]))
    peaks.push(peak)
  }
  while (peaks.length < frames.length) peaks.push(0)
  const sorted = [...peaks].sort((a, b) => a - b)
  const p30 = sorted[Math.floor((sorted.length - 1) * .3)] ?? 0
  const p90 = sorted[Math.floor((sorted.length - 1) * .9)] ?? 0
  const threshold = Math.max(1e-4, p30 * 4)
  const speech = peaks.map(value => value > threshold)
  const transientThreshold = Math.max(threshold, p90 * .5)
  const click = new Array(frames.length).fill(false)
  for (const hint of hints) {
    const first = Math.max(0, Math.floor((hint.at - 1024 + SMARTNET_AUX_HOP) / SMARTNET_AUX_HOP))
    const last = Math.min(frames.length - 1, Math.floor((hint.at + 2400) / SMARTNET_AUX_HOP))
    for (let frame = first; frame <= last; frame++) click[frame] = true
  }
  const pause = speech.map((isSpeech, index) => {
    if (isSpeech) return false
    for (let at = Math.max(0, index - 45); at <= Math.min(speech.length - 1, index + 45); at++) {
      if (speech[at]) return false
    }
    return true
  })
  return {
    speech,
    click,
    pause,
    cleanTransientProxy: peaks.map((value, index) => speech[index] && value >= transientThreshold),
    speechHeadBurst3to6: labelShortSpeechBursts(frames, TRANSIENT_VETO_PROFILE),
  }
}

export function loadAuxiliaryScene(file, sceneName) {
  let selected = file
  if (Array.isArray(file.scenes)) {
    if (!sceneName) throw new Error('для файла с несколькими сценами нужен --scene')
    selected = file.scenes.find(scene => scene.scene === sceneName || scene.name === sceneName)
    if (!selected) throw new Error(`сцена ${sceneName} не найдена в traces`)
  }
  if (file.hop !== undefined && file.hop !== SMARTNET_AUX_HOP) throw new Error('ожидались вероятности с шагом 480')
  if (file.rate !== undefined && file.rate !== 48_000) throw new Error('ожидалась частота 48000')
  const raw = selected.probabilities ?? selected.frames
  if (!Array.isArray(raw)) throw new Error('в файле нет probabilities/frames')
  const transientAvailable = raw.every(frame => Array.isArray(frame) && frame.length >= 2)
    || (Array.isArray(selected.auxiliary?.speech) && Array.isArray(selected.auxiliary?.transient))
  let frames
  if (Array.isArray(selected.auxiliary?.speech) && Array.isArray(selected.auxiliary?.transient)) {
    if (selected.auxiliary.speech.length !== selected.auxiliary.transient.length) throw new Error('auxiliary heads have different lengths')
    frames = selected.auxiliary.speech.map((speech, index) => [speech, selected.auxiliary.transient[index], selected.auxiliary.interferer?.[index] ?? null])
  } else {
    frames = raw.map((frame, index) => {
      if (Array.isArray(frame)) {
        if (frame.length < 2) throw new Error(`frame ${index} needs speech and transient`)
        return [frame[0], frame[1], frame[2] ?? null]
      }
      if (!Number.isFinite(frame)) throw new Error(`invalid speech probability at frame ${index}`)
      return [frame, null, null]
    })
  }
  for (const [index, frame] of frames.entries()) {
    if (!Number.isFinite(frame[0]) || frame[0] < 0 || frame[0] > 1) throw new Error(`invalid speech probability at frame ${index}`)
    if (frame[1] != null && (!Number.isFinite(frame[1]) || frame[1] < 0 || frame[1] > 1)) throw new Error(`invalid transient probability at frame ${index}`)
  }
  if (transientAvailable && frames.some(frame => frame[1] == null)) throw new Error('incomplete transient head')
  const labels = selected.labels ?? null
  if (labels) {
    for (const key of ['speech', 'click', 'pause', 'cleanTransientProxy', 'speechHeadBurst3to6']) {
      if (!Array.isArray(labels[key]) || labels[key].length !== frames.length) throw new Error(`label ${key} is not aligned`)
    }
  }
  return {
    frames,
    labels,
    hints: selected.hints ?? [],
    transientAvailable,
    model: selected.model ?? file.model ?? null,
    modelSha256: selected.modelSha256 ?? file.modelSha256 ?? null,
    corpusSha256: selected.corpusSha256 ?? file.corpusSha256 ?? null,
    scene: selected.scene ?? selected.name ?? sceneName ?? null,
    kind: selected.kind ?? null,
  }
}

export async function evaluatePauseGateScene({ input, clean, auxiliary, noClick, cleanControl }) {
  const length = Math.min(input.length, clean.length)
  const source = input.subarray(0, length)
  const reference = clean.subarray(0, length)
  const speech = oracleSpeech(reference)
  const frames = auxiliary.frames
  const speechProbabilities = frames.map(frame => frame[0])
  const base = await applyGate(source, speechProbabilities, speech, null)
  const qa = await applyGate(source, speechProbabilities, speech, QA_PROFILE)
  const vetoResult = auxiliary.transientAvailable ? vetoTransientSpeechBursts(frames, TRANSIENT_VETO_PROFILE) : null
  const veto = vetoResult ? await applyGate(source, vetoResult.probabilities, speech, QA_PROFILE) : null
  const labels = auxiliary.labels ?? fallbackLabels(reference, frames, auxiliary.hints)
  const measured = arm => ({ ...measure(reference, arm.output, speech), gate: arm.stats })
  const qaMetrics = measured(qa)
  const baseMetrics = measured(base)
  const vetoMetrics = veto ? measured(veto) : null
  const comparison = veto ? comparePauseGateArms({
    clean: reference,
    qa: qa.output,
    vetoOutput: veto.output,
    veto: vetoResult,
    labels,
    hints: auxiliary.hints,
    noClick: noClick ?? (auxiliary.hints.length === 0),
    cleanControl: cleanControl ?? (auxiliary.kind === 'clean'),
  }) : null
  const causality = vetoResult ? {
    ...vetoResult.causality,
    offlineEnvelopeReplay: true,
    existingGateReserveMs: 49,
    measuredRuntimeLatencyMs: null,
    boundary: 'Helper uses non-causal run-boundary confirmation; this script replays a frozen offline envelope and does not measure Worklet/network scheduling.',
  } : null
  const result = {
    scene: auxiliary.scene,
    seconds: +(length / 48_000).toFixed(2),
    oracleSpeechFrames: speech.filter(Boolean).length,
    profile: {
      base: { floorDb: 18, lowShelfDb: 0, afterFrames: 6 },
      qa: QA_PROFILE,
      veto: { ...QA_PROFILE, ...TRANSIENT_VETO_PROFILE },
    },
    production: measure(reference, source, speech),
    base: baseMetrics,
    qa: qaMetrics,
    veto: vetoMetrics,
    qaVsBasePauseDeltaDb: +(qaMetrics.pauseRmsDb - baseMetrics.pauseRmsDb).toFixed(2),
    qaVsBaseSiSdrDeltaDb: +(qaMetrics.siSdrDb - baseMetrics.siSdrDb).toFixed(2),
    vetoVsQaPauseDeltaDb: vetoMetrics ? +(vetoMetrics.pauseRmsDb - qaMetrics.pauseRmsDb).toFixed(2) : null,
    vetoVsQaSiSdrDeltaDb: vetoMetrics ? +(vetoMetrics.siSdrDb - qaMetrics.siSdrDb).toFixed(2) : null,
    transientVeto: vetoResult ? {
      available: true,
      stats: vetoResult.stats,
      bursts: vetoResult.bursts,
      causality,
      comparison,
      conservativeGate: evaluateConservativeGate(comparison, causality, true),
    } : { available: false, reason: 'speech-only probability file has no transient head' },
    model: auxiliary.model,
    modelSha256: auxiliary.modelSha256,
    corpusSha256: auxiliary.corpusSha256,
    boundary: 'Offline neural-stage pause-gate simulation on reused corpus audio; no production wiring, model change, listening test or physical call.',
  }
  return { result, outputs: { base: base.output, qa: qa.output, veto: veto?.output ?? null } }
}

async function main() {
  if (process.features.typescript !== 'transform') {
    const again = spawnSync(
      process.execPath,
      ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      { stdio: 'inherit' },
    )
    process.exit(again.status ?? 1)
  }
  const args = parseArgs(process.argv.slice(2))
  const production = readWav(await readFile(args.input))
  const clean = readWav(await readFile(args.clean))
  const probabilityFile = JSON.parse(await readFile(args.probabilities, 'utf8'))
  if (production.sampleRate !== 48_000 || clean.sampleRate !== 48_000) throw new Error('нужен 48 kHz')
  const auxiliary = loadAuxiliaryScene(probabilityFile, args.scene)
  const evaluated = await evaluatePauseGateScene({
    input: production.samples,
    clean: clean.samples,
    auxiliary,
  })
  await mkdir(args.outDir, { recursive: true })
  const basePath = join(args.outDir, `${args.label}-base.wav`)
  const qaPath = join(args.outDir, `${args.label}-qa24.wav`)
  const vetoPath = join(args.outDir, `${args.label}-veto24.wav`)
  await writeFile(basePath, writeWav(evaluated.outputs.base, 48_000))
  await writeFile(qaPath, writeWav(evaluated.outputs.qa, 48_000))
  const outputs = { basePath, qaPath }
  if (evaluated.outputs.veto) {
    await writeFile(vetoPath, writeWav(evaluated.outputs.veto, 48_000))
    outputs.vetoPath = vetoPath
  }
  const report = { ...evaluated.result, label: args.label, outputs }
  if (args.report) {
    await mkdir(dirname(resolve(args.report)), { recursive: true })
    await writeFile(resolve(args.report), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }
  console.log(JSON.stringify(report, null, 2))
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : ''
const modulePath = resolve(fileURLToPath(import.meta.url))
if (invokedPath && (process.platform === 'win32'
  ? invokedPath.toLowerCase() === modulePath.toLowerCase()
  : invokedPath === modulePath)) await main()

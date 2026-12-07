// Research-only full development-corpus scorer for causal hint-conditioned v2.
// Does not read or write any final holdout and does not modify production audio.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav, writeWav } from './wav.mjs'
import { applyGate, measure, oracleSpeech } from './pause-gate-ab.mjs'
import {
  aggregateComparisons, comparePauseGateArms, evaluateConservativeGate, median,
} from './pause-gate-metrics.mjs'
import { TRANSIENT_VETO_V2_PROFILE, V2_CONSERVATIVE_GATE, vetoTransientSpeechBurstsV2 } from './transient-veto-v2.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exit(child.status ?? 1)
}

function parseArgs(argv) {
  const out = { scenes: [], audioScenes: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const value = () => {
      const next = argv[++i]
      if (!next || next.startsWith('--')) throw new Error(`Missing value for ${arg}`)
      return next
    }
    if (arg === '--corpus') out.corpus = value()
    else if (arg === '--traces') out.traces = value()
    else if (arg === '--out') out.out = value()
    else if (arg === '--scene') out.scenes.push(value())
    else if (arg === '--audio-dir') out.audioDir = value()
    else if (arg === '--audio-scene') out.audioScenes.push(value())
    else throw new Error(`Unknown argument: ${arg}`)
  }
  for (const key of ['corpus', 'traces', 'out']) if (!out[key]) throw new Error(`Missing --${key}`)
  if (out.audioScenes.length && !out.audioDir) throw new Error('--audio-scene requires --audio-dir')
  return out
}

const args = parseArgs(process.argv.slice(2))
const corpusPath = resolve(args.corpus)
const tracePath = resolve(args.traces)
const outPath = resolve(args.out)
const corpusBytes = await readFile(corpusPath)
const traceBytes = await readFile(tracePath)
const corpusSha256 = createHash('sha256').update(corpusBytes).digest('hex')
const corpus = JSON.parse(corpusBytes.toString('utf8'))
const traces = JSON.parse(traceBytes.toString('utf8'))
if (traces.schema !== 'smartnet-aux-traces-v1' || traces.hop !== 480 || traces.rate !== 48_000) throw new Error('Unsupported auxiliary trace schema')
if (traces.corpusSha256 !== corpusSha256) throw new Error('Trace/corpus SHA-256 mismatch')
if (!Array.isArray(traces.scenes) || !Array.isArray(corpus.scenes)) throw new Error('Invalid corpus/trace scenes')
const modelPath = resolve(traces.model)
const modelBytes = await readFile(modelPath)
const modelSha256 = createHash('sha256').update(modelBytes).digest('hex')
if (modelSha256 !== traces.modelSha256) throw new Error('Current model SHA-256 does not match traces')
const contractPath = modelPath.replace(/\.onnx$/i, '.json')
const contract = JSON.parse(await readFile(contractPath, 'utf8'))
if (contract.sha256 !== modelSha256) throw new Error('Model sidecar SHA-256 mismatch')

const selected = new Set(args.scenes)
const audioSelected = new Set(args.audioScenes)
const sceneByName = new Map(corpus.scenes.map(scene => [scene.name, scene]))
const traceByName = new Map(traces.scenes.map(scene => [scene.scene, scene]))
if (traceByName.size !== traces.scenes.length) throw new Error('Duplicate trace scenes')
const scenes = corpus.scenes.filter(scene => !selected.size || selected.has(scene.name))
if (!scenes.length) throw new Error('No matching corpus scenes')
if (selected.size && scenes.length !== selected.size) throw new Error('One or more --scene names were not found')
for (const name of audioSelected) if (!sceneByName.has(name)) throw new Error(`Unknown --audio-scene ${name}`)

const rows = []
const comparisons = []
const outputDir = args.audioDir ? resolve(args.audioDir) : null
if (outputDir) await mkdir(outputDir, { recursive: true })
const qaProfile = Object.freeze({ floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 })
for (const scene of scenes) {
  const trace = traceByName.get(scene.name)
  if (!trace) throw new Error(`Missing trace scene ${scene.name}`)
  const inputBytes = await readFile(resolve(dirname(corpusPath), scene.input ?? `${scene.name}-input.wav`))
  const cleanBytes = await readFile(resolve(dirname(corpusPath), scene.clean ?? `${scene.name}-clean.wav`))
  const inputSha256 = createHash('sha256').update(inputBytes).digest('hex')
  const cleanSha256 = createHash('sha256').update(cleanBytes).digest('hex')
  if (trace.inputSha256 !== inputSha256 || trace.cleanSha256 !== cleanSha256) throw new Error(`Trace audio hash mismatch: ${scene.name}`)
  const modelAudioPath = resolve(dirname(corpusPath), scene.model ?? `${scene.name}-model.wav`)
  const modelAudioBytes = await readFile(modelAudioPath)
  const modelAudio = readWav(modelAudioBytes)
  const clean = readWav(cleanBytes)
  if (modelAudio.sampleRate !== 48_000 || clean.sampleRate !== 48_000 || modelAudio.samples.length !== clean.samples.length) {
    throw new Error(`Invalid aligned model/clean audio: ${scene.name}`)
  }
  const length = Math.min(modelAudio.samples.length, clean.samples.length)
  const input = modelAudio.samples.subarray(0, length)
  const reference = clean.samples.subarray(0, length)
  const speech = oracleSpeech(reference)
  const frames = trace.probabilities
  const hints = trace.hints ?? []
  const clickPresent = scene.clickPresent ?? hints.length > 0
  const cleanControl = scene.kind === 'clean' || scene.controlType === 'event-only-clean'
  const speechProbabilities = frames.map(frame => frame[0])
  const base = await applyGate(input, speechProbabilities, speech, null)
  const qa = await applyGate(input, speechProbabilities, speech, qaProfile)
  const transientVeto = vetoTransientSpeechBurstsV2(frames, hints, TRANSIENT_VETO_V2_PROFILE)
  const veto = await applyGate(input, transientVeto.probabilities, speech, qaProfile)
  const measured = arm => ({ ...measure(reference, arm.output, speech), gate: arm.stats })
  const baseMetrics = measured(base)
  const qaMetrics = measured(qa)
  const vetoMetrics = measured(veto)
  const comparison = comparePauseGateArms({
    clean: reference,
    qa: qa.output,
    vetoOutput: veto.output,
    veto: transientVeto,
    labels: trace.labels,
    hints: clickPresent ? hints : [],
    noClick: !clickPresent,
    cleanControl,
  })
  rows.push({
    scene: scene.name,
    kind: scene.kind,
    controlType: scene.controlType ?? null,
    clickPresent,
    cleanControl,
    audioUnchanged: scene.audioUnchanged ?? false,
    selection: scene.selection ?? null,
    snrDb: scene.snrDb ?? null,
    noise: scene.noise ?? null,
    hintEvents: hints.length,
    clickEvents: clickPresent ? hints.length : 0,
    seconds: +(length / 48_000).toFixed(2),
    oracleSpeechFrames: speech.filter(Boolean).length,
    production: measure(reference, input, speech),
    base: baseMetrics,
    qa: qaMetrics,
    veto: vetoMetrics,
    qaVsBasePauseDeltaDb: +(qaMetrics.pauseRmsDb - baseMetrics.pauseRmsDb).toFixed(2),
    qaVsBaseSiSdrDeltaDb: +(qaMetrics.siSdrDb - baseMetrics.siSdrDb).toFixed(2),
    vetoVsQaPauseDeltaDb: +(vetoMetrics.pauseRmsDb - qaMetrics.pauseRmsDb).toFixed(2),
    vetoVsQaSiSdrDeltaDb: +(vetoMetrics.siSdrDb - qaMetrics.siSdrDb).toFixed(2),
    modelAudioPath,
    modelAudioSha256: createHash('sha256').update(modelAudioBytes).digest('hex'),
    inputSha256,
    cleanSha256,
    transientVeto: {
      available: true,
      profile: transientVeto.profile,
      stats: transientVeto.stats,
      decisions: transientVeto.decisions,
      causality: transientVeto.causality,
      comparison,
    },
  })
  comparisons.push(comparison)
  if (outputDir && audioSelected.has(scene.name)) {
    await writeFile(resolve(outputDir, `${scene.name}-base.wav`), writeWav(base.output, 48_000))
    await writeFile(resolve(outputDir, `${scene.name}-qa24.wav`), writeWav(qa.output, 48_000))
    await writeFile(resolve(outputDir, `${scene.name}-veto24.wav`), writeWav(veto.output, 48_000))
  }
}

const overall = aggregateComparisons(comparisons)
const noClick = aggregateComparisons(comparisons.filter((_, index) => !rows[index].clickPresent))
const cleanControls = aggregateComparisons(comparisons.filter((_, index) => rows[index].cleanControl))
const clickScenes = aggregateComparisons(comparisons.filter((_, index) => rows[index].clickPresent))
const hintOnlyControls = aggregateComparisons(comparisons.filter((_, index) => rows[index].controlType && !rows[index].clickPresent))
const controlTypes = [...new Set(rows.map(row => row.controlType).filter(Boolean))].sort().map(type => {
  const group = comparisons.filter((_, index) => rows[index].controlType === type)
  return { controlType: type, ...aggregateComparisons(group) }
})
const kinds = [...new Set(rows.map(row => row.kind))].sort().map(kind => {
  const group = comparisons.filter((_, index) => rows[index].kind === kind)
  const aggregate = aggregateComparisons(group)
  return {
    kind,
    scenes: rows.filter(row => row.kind === kind).length,
    vetoedFrames: aggregate.decisions.vetoedFrames,
    falseVetoFrames: aggregate.decisions.falseVetoFrames,
    falseVetoRate: aggregate.decisions.falseVetoRate,
    hintOnlyVetoFrames: aggregate.decisions.hintOnlyVetoFrames,
    speechWindowRegressions: aggregate.speechWindows.regressions,
    speechWindowRegressionRate: aggregate.speechWindows.regressionRate,
    medianClickResidualImprovementDb: aggregate.click.medianResidualImprovementDb,
    medianPauseOutputImprovementDb: aggregate.pause.medianOutputImprovementDb,
  }
})
const armSummary = arm => ({
  scenes: rows.length,
  medianSiSdrDb: median(rows.map(row => row[arm].siSdrDb)),
  worstSiSdrDb: rows.length ? Math.min(...rows.map(row => row[arm].siSdrDb)) : null,
  medianPauseRmsDb: median(rows.map(row => row[arm].pauseRmsDb)),
  medianSpeechRmsDb: median(rows.map(row => row[arm].speechRmsDb)),
})
const causalityRows = rows.map(row => row.transientVeto.causality)
const maximumCausality = key => causalityRows.length ? Math.max(...causalityRows.map(row => row[key] ?? 0)) : null
const causality = causalityRows.length ? {
  causal: causalityRows.every(row => row.causal === true),
  hintConditioned: causalityRows.every(row => row.hintConditioned === true),
  lookaheadFrames: maximumCausality('lookaheadFrames'),
  lookaheadMs: maximumCausality('lookaheadMs'),
  maxAdditionalLatencySamples: maximumCausality('maxAdditionalLatencySamples'),
  additionalLatencySamples: maximumCausality('additionalLatencySamples'),
  additionalLatencyMs: maximumCausality('additionalLatencyMs'),
  retroactivelyRewrittenFrames: maximumCausality('retroactivelyRewrittenFrames'),
  classifierHopMs: causalityRows[0].classifierHopMs,
  existingGateReserveMs: causalityRows[0].existingGateReserveMs,
  exceedsExistingGateReserveMs: maximumCausality('exceedsExistingGateReserveMs'),
  decisionSampleThroughFormula: causalityRows[0].decisionSampleThroughFormula,
  prefixInvariant: causalityRows.every(row => row.prefixInvariant === true),
  hintWindow: causalityRows[0].hintWindow,
  note: 'Worst case across scenes. Third-frame decision only; no future hint, lookahead or retroactive rewrite.',
  boundary: 'Causal helper; offline frozen-envelope replay. Runtime Worklet/network latency was not measured.',
} : null
const conservativeGate = evaluateConservativeGate(overall, causality, true)
const report = {
  schema: 'smartnet-transient-veto-v2-corpus-v1',
  developmentOnly: true,
  corpus: corpusPath,
  corpusSha256,
  traces: tracePath,
  tracesSha256: createHash('sha256').update(traceBytes).digest('hex'),
  model: modelPath,
  modelSha256,
  contractPath,
  profile: {
    base: { floorDb: 18, lowShelfDb: 0, afterFrames: 6 },
    qa: qaProfile,
    transientVeto: TRANSIENT_VETO_V2_PROFILE,
  },
  conservativeGate,
  causality,
  summary: {
    scenes: rows.length,
    originalScenes: rows.filter(row => !row.controlType).length,
    addedControls: rows.filter(row => row.controlType).length,
    noClickScenes: noClick.scenes,
    cleanControlScenes: cleanControls.scenes,
    clickScenes: clickScenes.scenes,
    clickEvents: overall.click.count,
    eligibleRuns: rows.reduce((total, row) => total + row.transientVeto.stats.eligibleRuns, 0),
    vetoedRuns: rows.reduce((total, row) => total + row.transientVeto.stats.vetoedRuns, 0),
    missedEligibleRuns: rows.reduce((total, row) => total + row.transientVeto.stats.missedEligibleRuns, 0),
    arms: { production: armSummary('production'), base: armSummary('base'), qa: armSummary('qa'), veto: armSummary('veto') },
    qaVsBase: {
      medianSiSdrDeltaDb: median(rows.map(row => row.qaVsBaseSiSdrDeltaDb)),
      medianPauseDeltaDb: median(rows.map(row => row.qaVsBasePauseDeltaDb)),
    },
    vetoVsQa: {
      medianSiSdrDeltaDb: median(rows.map(row => row.vetoVsQaSiSdrDeltaDb)),
      worstSiSdrDeltaDb: rows.length ? Math.min(...rows.map(row => row.vetoVsQaSiSdrDeltaDb)) : null,
      medianPauseDeltaDb: median(rows.map(row => row.vetoVsQaPauseDeltaDb)),
    },
  },
  overall,
  noClick,
  cleanControls,
  clickScenes,
  hintOnlyControls,
  controlTypes,
  kinds,
  scenes: rows,
  thresholds: V2_CONSERVATIVE_GATE,
  boundary: 'Development corpus only. No final holdout, production runtime, model weights, listening acceptance or physical call. Proxy labels are signal-based and controls are not an independent test set.',
}
await mkdir(dirname(outPath), { recursive: true })
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({
  out: outPath,
  modelSha256,
  summary: report.summary,
  conservativeGate,
  causality,
  overall: {
    speechWindows: overall.speechWindows,
    decisions: overall.decisions,
    click: { count: overall.click.count, medianResidualImprovementDb: overall.click.medianResidualImprovementDb,
      p10ResidualImprovementDb: overall.click.p10ResidualImprovementDb },
    pause: overall.pause,
  },
  hintOnlyControls: {
    scenes: hintOnlyControls.scenes,
    decisions: hintOnlyControls.decisions,
    speechWindows: hintOnlyControls.speechWindows,
  },
}, null, 2))

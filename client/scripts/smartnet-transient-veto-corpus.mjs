// Research-only corpus runner for the offline SmartNet transient-veto prototype.
// Reads auxiliary traces produced by smartnet-aux-audit.mjs and the existing
// corpus neural-stage WAVs. It never writes production assets or model weights.
//
// Example:
//   node scripts/smartnet-transient-veto-corpus.mjs \
//     --corpus ../output/transient-repair-20261106/corpus.json \
//     --traces ../output/transient-veto-20261129/aux-traces.json \
//     --out ../output/transient-veto-20261129/corpus-report.json
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav, writeWav } from './wav.mjs'
import { evaluatePauseGateScene, loadAuxiliaryScene } from './pause-gate-ab.mjs'
import {
  aggregateComparisons, evaluateConservativeGate, median,
} from './pause-gate-metrics.mjs'
import { CONSERVATIVE_VETO_GATE, TRANSIENT_VETO_PROFILE } from './transient-veto.mjs'

if (process.features.typescript !== 'transform') {
  const child = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', windowsHide: true })
  process.exit(child.status ?? 1)
}

function parseArgs(argv) {
  const out = { scenes: [], audioScenes: [], audioSuffix: '-model.wav' }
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
    else if (arg === '--audio-suffix') out.audioSuffix = value()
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
for (const scene of scenes) {
  const trace = traceByName.get(scene.name)
  if (!trace) throw new Error(`Missing trace scene ${scene.name}`)
  const inputBytes = await readFile(resolve(dirname(corpusPath), `${scene.name}-input.wav`))
  const cleanBytes = await readFile(resolve(dirname(corpusPath), `${scene.name}-clean.wav`))
  const inputSha256 = createHash('sha256').update(inputBytes).digest('hex')
  const cleanSha256 = createHash('sha256').update(cleanBytes).digest('hex')
  if (trace.inputSha256 !== inputSha256 || trace.cleanSha256 !== cleanSha256) throw new Error(`Trace audio hash mismatch: ${scene.name}`)
  const modelAudioPath = resolve(dirname(corpusPath), `${scene.name}${args.audioSuffix}`)
  const modelAudioBytes = await readFile(modelAudioPath)
  const modelAudio = readWav(modelAudioBytes)
  const clean = readWav(cleanBytes)
  if (modelAudio.sampleRate !== 48_000 || clean.sampleRate !== 48_000 || modelAudio.samples.length !== clean.samples.length) {
    throw new Error(`Invalid aligned model/clean audio: ${scene.name}`)
  }
  const auxiliary = loadAuxiliaryScene(traces, scene.name)
  const evaluated = await evaluatePauseGateScene({
    input: modelAudio.samples,
    clean: clean.samples,
    auxiliary,
    noClick: (scene.hints?.length ?? 0) === 0,
    cleanControl: scene.kind === 'clean',
  })
  if (!evaluated.result.transientVeto.available) throw new Error(`Transient head missing: ${scene.name}`)
  const { transientVeto, ...sceneResult } = evaluated.result
  rows.push({
    ...sceneResult,
    kind: scene.kind,
    snrDb: scene.snrDb ?? null,
    noise: scene.noise ?? null,
    clickEvents: scene.hints?.length ?? 0,
    modelAudioPath,
    modelAudioSha256: createHash('sha256').update(modelAudioBytes).digest('hex'),
    transientVeto: {
      available: true,
      stats: transientVeto.stats,
      causality: transientVeto.causality,
      comparison: transientVeto.comparison,
    },
  })
  comparisons.push(transientVeto.comparison)
  if (outputDir && audioSelected.has(scene.name)) {
    await writeFile(resolve(outputDir, `${scene.name}-base.wav`), writeWav(evaluated.outputs.base, 48_000))
    await writeFile(resolve(outputDir, `${scene.name}-qa24.wav`), writeWav(evaluated.outputs.qa, 48_000))
    await writeFile(resolve(outputDir, `${scene.name}-veto24.wav`), writeWav(evaluated.outputs.veto, 48_000))
  }
}

const overall = aggregateComparisons(comparisons)
const noClick = aggregateComparisons(comparisons.filter((_, index) => rows[index].clickEvents === 0))
const cleanControls = aggregateComparisons(comparisons.filter((_, index) => rows[index].kind === 'clean'))
const clickScenes = aggregateComparisons(comparisons.filter((_, index) => rows[index].clickEvents > 0))
const kinds = [...new Set(rows.map(row => row.kind))].sort().map(kind => {
  const group = comparisons.filter((_, index) => rows[index].kind === kind)
  const aggregate = aggregateComparisons(group)
  return {
    kind,
    scenes: rows.filter(row => row.kind === kind).length,
    vetoedFrames: aggregate.decisions.vetoedFrames,
    falseVetoFrames: aggregate.decisions.falseVetoFrames,
    falseVetoRate: aggregate.decisions.falseVetoRate,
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
  offlineConfirmation: causalityRows.every(row => row.offlineConfirmation === true),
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
  note: 'Worst case across scenes. Offline run-boundary confirmation preserves long speech but is not realtime-causal.',
  boundary: causalityRows[0].boundary,
} : null
const conservativeGate = evaluateConservativeGate(overall, causality, true)
const report = {
  schema: 'smartnet-transient-veto-corpus-v1',
  corpus: corpusPath,
  corpusSha256,
  traces: tracePath,
  tracesSha256: createHash('sha256').update(traceBytes).digest('hex'),
  model: modelPath,
  modelSha256,
  contractPath,
  modelAudioSuffix: args.audioSuffix,
  modelAudioSource: 'Existing corpus neural-stage WAVs; auxiliary probabilities are freshly inferred by smartnet-aux-audit.mjs.',
  profile: {
    base: { floorDb: 18, lowShelfDb: 0, afterFrames: 6 },
    qa: { floorDb: 24, lowShelfDb: 0, lowShelfHz: 500, afterFrames: 6 },
    transientVeto: TRANSIENT_VETO_PROFILE,
  },
  conservativeGate,
  causality,
  summary: {
    scenes: rows.length,
    noClickScenes: noClick.scenes,
    cleanControlScenes: cleanControls.scenes,
    clickScenes: clickScenes.scenes,
    clickEvents: overall.click.count,
    shortSpeechHeadBursts: rows.reduce((total, row) => total + row.transientVeto.stats.shortBursts, 0),
    vetoedShortSpeechHeadBursts: rows.reduce((total, row) => total + row.transientVeto.stats.vetoedShortBursts, 0),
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
  kinds,
  scenes: rows,
  thresholds: CONSERVATIVE_VETO_GATE,
  boundary: 'Research-only offline simulation on reused public/synthetic corpus scenes. Clean-transient/plosive labels are signal proxies. No independent holdout, listening acceptance, physical microphone/call, production runtime change or model-weight change.',
}
await mkdir(dirname(outPath), { recursive: true })
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({
  out: outPath,
  modelSha256,
  scenes: rows.length,
  noClickScenes: noClick.scenes,
  cleanControlScenes: cleanControls.scenes,
  clickEvents: overall.click.count,
  conservativeGate,
  summary: report.summary,
  overall: {
    speechWindows: overall.speechWindows,
    decisions: overall.decisions,
    click: { count: overall.click.count, medianResidualImprovementDb: overall.click.medianResidualImprovementDb,
      p10ResidualImprovementDb: overall.click.p10ResidualImprovementDb },
    pause: overall.pause,
  },
}, null, 2))

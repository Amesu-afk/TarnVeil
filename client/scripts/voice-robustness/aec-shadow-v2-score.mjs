import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav } from '../wav.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')
const OUT = resolve(REPO, process.env.AEC_SHADOW_V2_OUTPUT ?? 'output/aec-shadow-v2-20261130')
const V1_OUT = resolve(REPO, process.env.AEC_SHADOW_V1_OUTPUT ?? 'output/aec-shadow-v1-20261130-resume-4')
const RATE = 48_000
const HOP = 480
const FLOOR = 1e-20
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const hashFile = async path => sha(await readFile(path))
const json = value => JSON.stringify(value, null, 2) + '\n'

// Reuse the completed v1 metric implementation without modifying it. Its
// output root is selected once, before import, so all v1 formulas and window
// definitions remain byte-for-byte the same code that scored v1.
process.env.AEC_SHADOW_OUTPUT = OUT
const { scoreScene, windowMetric, percentile: _percentile, median } = await import('./aec-shadow-score.mjs')

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

function minimum(values) {
  const finite = values.filter(Number.isFinite)
  return finite.length ? Math.min(...finite) : null
}

function maximum(values) {
  const finite = values.filter(Number.isFinite)
  return finite.length ? Math.max(...finite) : null
}

function round(value, digits = 9) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : value
}

function db(value) {
  return 20 * Math.log10(Math.max(Math.abs(Number(value)), FLOOR))
}

function ratioDb(numerator, denominator) {
  return 20 * Math.log10(Math.max(Number(numerator), FLOOR) / Math.max(Number(denominator), FLOOR))
}

function _rms(samples) {
  if (!samples.length) return 0
  let sum = 0
  for (const value of samples) sum += value * value
  return Math.sqrt(sum / samples.length)
}

function _peak(samples) {
  let maximum = 0
  for (const value of samples) maximum = Math.max(maximum, Math.abs(value))
  return maximum
}

function _projectedGain(target, output) {
  let ss = 0, sy = 0
  for (let i = 0; i < target.length; i++) { ss += target[i] * target[i]; sy += target[i] * output[i] }
  return ss > 1e-20 ? db(Math.abs(sy / ss)) : null
}

function _sliceRange(samples, start, end) {
  return samples.subarray(Math.max(0, Math.round(start * RATE)), Math.min(samples.length, Math.round(end * RATE)))
}

async function verifiedWave(path, expectedHash, expectedLength = null) {
  const bytes = await readFile(path)
  if (sha(bytes) !== expectedHash) throw new Error(`Output hash mismatch: ${path}`)
  const wave = readWav(bytes)
  if (wave.sampleRate !== RATE || !wave.samples.every(Number.isFinite)
    || (expectedLength !== null && wave.samples.length !== expectedLength)) throw new Error(`Invalid output WAV: ${path}`)
  return wave.samples
}

async function sourceWave(path, expectedHash) {
  const bytes = await readFile(path)
  if (sha(bytes) !== expectedHash) throw new Error(`Source hash mismatch: ${path}`)
  const wave = readWav(bytes)
  if (wave.sampleRate !== RATE || !wave.samples.every(Number.isFinite)) throw new Error(`Invalid source WAV: ${path}`)
  return wave.samples
}

function gate(id, label, passed, observed, threshold, failures = []) {
  return { id, label, passed: !!passed, observed, threshold, failureCount: failures.length, failures: failures.slice(0, 50) }
}

// Exact v1 gate logic and thresholds. No gate is removed, relaxed or replaced.
function buildGates(protocol, run, scenes) {
  const gates = protocol.gates
  const valid = scenes.filter(scene => scene.metricsAvailable)
  const noEcho = valid.filter(scene => scene.group === 'no-echo')
  const noEchoFailures = noEcho.filter(scene => !scene.noEcho?.rawBitExact || !scene.noEcho?.finalBitExact)
    .map(scene => ({ id: scene.id, raw: scene.noEcho?.rawBitExact, final: scene.noEcho?.finalBitExact }))
  const active = valid.flatMap(scene => scene.active100ms.map(metric => ({ id: scene.id, ...metric })))
  const whole = valid.flatMap(scene => scene.whole.map(metric => ({ id: scene.id, ...metric })))
  const silent = valid.flatMap(scene => scene.silent100ms.map(metric => ({ id: scene.id, ...metric })))
  const near100Failures = active.filter(metric => metric.fullErrorImprovementDb < -gates.nearSpeech100msErrorRegressionMaxDb)
    .map(metric => ({ id: metric.id, start: metric.start, improvementDb: metric.fullErrorImprovementDb }))
  const wholeFailures = whole.filter(metric => metric.fullErrorImprovementDb < -gates.nearSpeechWholeErrorRegressionMaxDb)
    .map(metric => ({ id: metric.id, window: metric.label, improvementDb: metric.fullErrorImprovementDb }))
  const projectionFailures = [...active, ...whole].filter(metric => Number.isFinite(metric.candidateProjectedVoiceGainDb)
    && metric.candidateProjectedVoiceGainDb < gates.projectedVoiceGainMinDb)
    .map(metric => ({ id: metric.id, start: metric.start, window: metric.label, gainDb: metric.candidateProjectedVoiceGainDb }))
  const direct = valid.filter(scene => scene.group === 'direct')
  const room = valid.filter(scene => scene.group === 'room')
  const directFailures = direct.filter(scene => scene.doubleTalk.fullErrorImprovementDb < gates.doubleTalkDirectMinFullErrorImprovementDb)
    .map(scene => ({ id: scene.id, improvementDb: scene.doubleTalk.fullErrorImprovementDb }))
  const roomFailures = room.filter(scene => scene.doubleTalk.fullErrorImprovementDb < gates.doubleTalkRoomMinFullErrorImprovementDb)
    .map(scene => ({ id: scene.id, improvementDb: scene.doubleTalk.fullErrorImprovementDb }))
  const echoMetrics = valid.filter(scene => scene.echoOnlyEligible)
    .flatMap(scene => scene.echoWindows.filter(metric => Number.isFinite(metric.echoOnlyErleDb))
      .map(metric => ({ id: scene.id, pathClass: scene.pathClass, start: metric.start, erleDb: metric.echoOnlyErleDb })))
  const directEchoFailures = echoMetrics.filter(metric => metric.pathClass === 'direct' && metric.erleDb < gates.echoOnlyDirectMinErleDb)
  const roomEchoFailures = echoMetrics.filter(metric => metric.pathClass === 'room' && metric.erleDb < gates.echoOnlyRoomMinErleDb)
  const disappears = valid.filter(scene => scene.group === 'disappears')
  const lagFailures = disappears.filter(scene => scene.disappearance?.releaseLagSeconds === null
    || scene.disappearance.releaseLagSeconds > gates.disappearanceReleaseLagMaxSeconds)
    .map(scene => ({ id: scene.id, lagSeconds: scene.disappearance?.releaseLagSeconds ?? null }))
  const postFailures = disappears.filter(scene => scene.disappearance?.postErleDb === null
    || scene.disappearance.postErleDb < gates.disappearancePostErleMinDb)
    .map(scene => ({ id: scene.id, postErleDb: scene.disappearance?.postErleDb ?? null }))
  const rmsFailures = silent.filter(metric => metric.noiseRmsGrowthDb > gates.noiseOnlyRmsGrowthMaxDb)
    .map(metric => ({ id: metric.id, start: metric.start, growthDb: metric.noiseRmsGrowthDb }))
  const peakFailures = silent.filter(metric => metric.noisePeakGrowthDb > gates.noiseOnlyPeakGrowthMaxDb)
    .map(metric => ({ id: metric.id, start: metric.start, growthDb: metric.noisePeakGrowthDb }))
  const p95Failures = valid.filter(scene => scene.aecP95Ms === null || scene.aecP95Ms > gates.aecP95MaxMs)
    .map(scene => ({ id: scene.id, p95Ms: scene.aecP95Ms }))
  const p99Failures = valid.filter(scene => scene.aecP99Ms === null || scene.aecP99Ms > gates.aecP99MaxMs)
    .map(scene => ({ id: scene.id, p99Ms: scene.aecP99Ms }))
  const smartnetFailures = valid.filter(scene => scene.smartnetP95Ratio === null || scene.smartnetP95Ratio > gates.smartnetP95CandidateToBaselineMaxRatio)
    .map(scene => ({ id: scene.id, ratio: scene.smartnetP95Ratio }))
  const runtimeFailures = run.rows.filter(row => row.runtimeFailure).map(row => ({ id: row.id, error: row.runtimeFailure }))

  return [
    gate('no-echo-bit-exact', 'No-echo: AEC и final A/B побитово равны после 480-sample компенсации', noEcho.length > 0 && !noEchoFailures.length,
      `${noEcho.length - noEchoFailures.length}/${noEcho.length}`, 'все', noEchoFailures),
    gate('near-speech-100ms', 'Near-speech: нет регрессии полной ошибки >0,2 дБ в 100 ms', !near100Failures.length,
      minimum(active.map(metric => metric.fullErrorImprovementDb)), `>= ${-gates.nearSpeech100msErrorRegressionMaxDb} дБ`, near100Failures),
    gate('near-speech-whole', 'Near-speech: нет whole/full/late регрессии >0,2 дБ', !wholeFailures.length,
      minimum(whole.map(metric => metric.fullErrorImprovementDb)), `>= ${-gates.nearSpeechWholeErrorRegressionMaxDb} дБ`, wholeFailures),
    gate('projected-voice', 'Проекция полезной речи не ниже −1 дБ', !projectionFailures.length,
      minimum([...active, ...whole].map(metric => metric.candidateProjectedVoiceGainDb)), `>= ${gates.projectedVoiceGainMinDb} дБ`, projectionFailures),
    gate('double-talk-direct', 'Double-talk direct: полная ошибка лучше >=15 дБ в каждой сцене', direct.length > 0 && !directFailures.length,
      minimum(direct.map(scene => scene.doubleTalk.fullErrorImprovementDb)), `>= ${gates.doubleTalkDirectMinFullErrorImprovementDb} дБ`, directFailures),
    gate('double-talk-room', 'Double-talk room: полная ошибка лучше >=10 дБ в каждой сцене', room.length > 0 && !roomFailures.length,
      minimum(room.map(scene => scene.doubleTalk.fullErrorImprovementDb)), `>= ${gates.doubleTalkRoomMinFullErrorImprovementDb} дБ`, roomFailures),
    gate('echo-only-direct', 'Echo-only direct: ERLE >=15 дБ в каждой паузе', echoMetrics.some(metric => metric.pathClass === 'direct') && !directEchoFailures.length,
      minimum(echoMetrics.filter(metric => metric.pathClass === 'direct').map(metric => metric.erleDb)), `>= ${gates.echoOnlyDirectMinErleDb} дБ`, directEchoFailures),
    gate('echo-only-room', 'Echo-only room: ERLE >=10 дБ в каждой паузе', echoMetrics.some(metric => metric.pathClass === 'room') && !roomEchoFailures.length,
      minimum(echoMetrics.filter(metric => metric.pathClass === 'room').map(metric => metric.erleDb)), `>= ${gates.echoOnlyRoomMinErleDb} дБ`, roomEchoFailures),
    gate('disappearance-lag', 'Disappearance: lag release <=0,5 с', disappears.length > 0 && !lagFailures.length,
      maximum(disappears.map(scene => scene.disappearance?.releaseLagSeconds)), `<= ${gates.disappearanceReleaseLagMaxSeconds} с`, lagFailures),
    gate('disappearance-post-erle', 'Disappearance: post ERLE >=20 дБ', disappears.length > 0 && !postFailures.length,
      minimum(disappears.map(scene => scene.disappearance?.postErleDb)), `>= ${gates.disappearancePostErleMinDb} дБ`, postFailures),
    gate('noise-rms', 'Target-silent 100 ms: рост RMS <=0,2 дБ', !rmsFailures.length,
      maximum(silent.map(metric => metric.noiseRmsGrowthDb)), `<= ${gates.noiseOnlyRmsGrowthMaxDb} дБ`, rmsFailures),
    gate('noise-peak', 'Target-silent 100 ms: рост peak <=0,2 дБ', !peakFailures.length,
      maximum(silent.map(metric => metric.noisePeakGrowthDb)), `<= ${gates.noiseOnlyPeakGrowthMaxDb} дБ`, peakFailures),
    gate('aec-p95', 'AEC p95 <=3 ms на 10 ms block (каждая сцена)', !p95Failures.length,
      maximum(valid.map(scene => scene.aecP95Ms)), `<= ${gates.aecP95MaxMs} ms`, p95Failures),
    gate('aec-p99', 'AEC p99 <=5 ms на 10 ms block (каждая сцена)', !p99Failures.length,
      maximum(valid.map(scene => scene.aecP99Ms)), `<= ${gates.aecP99MaxMs} ms`, p99Failures),
    gate('smartnet-p95', 'SmartNet p95 candidate/baseline <=1,1 (каждая сцена)', !smartnetFailures.length,
      maximum(valid.map(scene => scene.smartnetP95Ratio)), `<= ${gates.smartnetP95CandidateToBaselineMaxRatio}`, smartnetFailures),
    gate('runtime-failures', 'Ноль runtime failures', run.complete && !runtimeFailures.length,
      runtimeFailures.length, `<= ${gates.runtimeFailuresMax}`, runtimeFailures),
  ]
}

function csvValue(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(Number(value.toFixed(9))) : ''
  return JSON.stringify(value)
}

function csvRow(scene) {
  return {
    id: scene.id, corpus: scene.corpus, condition: scene.condition, group: scene.group, pathClass: scene.pathClass,
    quiet: scene.quiet, runtimeFailure: scene.runtimeFailure, metricsAvailable: scene.metricsAvailable,
    noEchoRawBitExact: scene.noEcho?.rawBitExact ?? null, noEchoFinalBitExact: scene.noEcho?.finalBitExact ?? null,
    doubleTalkImprovementDb: scene.doubleTalk?.fullErrorImprovementDb ?? null,
    worst100msImprovementDb: scene.worst100msImprovementDb ?? null, worstWholeImprovementDb: scene.worstWholeImprovementDb ?? null,
    minimumProjectedVoiceGainDb: scene.minimumProjectedVoiceGainDb ?? null,
    echoEarlyErleDb: scene.echoWindows?.[0]?.echoOnlyErleDb ?? null, echoLateErleDb: scene.echoWindows?.[1]?.echoOnlyErleDb ?? null,
    releaseLagSeconds: scene.disappearance?.releaseLagSeconds ?? null, postErleDb: scene.disappearance?.postErleDb ?? null,
    maxNoiseRmsGrowthDb: scene.maxNoiseRmsGrowthDb ?? null, maxNoisePeakGrowthDb: scene.maxNoisePeakGrowthDb ?? null,
    maxRawAecRmsGrowthDb: scene.maxRawAecRmsGrowthDb ?? null, maxRawAecPeakGrowthDb: scene.maxRawAecPeakGrowthDb ?? null,
    aecP95Ms: scene.aecP95Ms ?? null, aecP99Ms: scene.aecP99Ms ?? null,
    baselineSmartnetP95Ms: scene.baselineSmartnetP95Ms ?? null, candidateSmartnetP95Ms: scene.candidateSmartnetP95Ms ?? null,
    smartnetP95Ratio: scene.smartnetP95Ratio ?? null,
  }
}

function aggregate(scenes) {
  const valid = scenes.filter(scene => scene.metricsAvailable)
  const direct = valid.filter(scene => scene.group === 'direct')
  const room = valid.filter(scene => scene.group === 'room')
  const disappears = valid.filter(scene => scene.group === 'disappears')
  const noEcho = valid.filter(scene => scene.group === 'no-echo')
  const echo = valid.filter(scene => scene.echoOnlyEligible).flatMap(scene => scene.echoWindows.map(metric => ({ ...metric, pathClass: scene.pathClass })))
  return {
    sceneCount: scenes.length,
    noEchoTotal: noEcho.length,
    noEchoExact: noEcho.filter(scene => scene.noEcho?.rawBitExact && scene.noEcho?.finalBitExact).length,
    directDoubleTalkMinDb: round(minimum(direct.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    directDoubleTalkMedianDb: round(median(direct.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    roomDoubleTalkMinDb: round(minimum(room.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    roomDoubleTalkMedianDb: round(median(room.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    worst100msImprovementMinDb: round(minimum(valid.map(scene => scene.worst100msImprovementDb))),
    worstWholeImprovementMinDb: round(minimum(valid.map(scene => scene.worstWholeImprovementDb))),
    minimumProjectedVoiceGainDb: round(minimum(valid.map(scene => scene.minimumProjectedVoiceGainDb))),
    directEchoErleMinDb: round(minimum(echo.filter(metric => metric.pathClass === 'direct').map(metric => metric.echoOnlyErleDb))),
    roomEchoErleMinDb: round(minimum(echo.filter(metric => metric.pathClass === 'room').map(metric => metric.echoOnlyErleDb))),
    disappearanceLagMaxSeconds: round(maximum(disappears.map(scene => scene.disappearance?.releaseLagSeconds))),
    disappearancePostErleMinDb: round(minimum(disappears.map(scene => scene.disappearance?.postErleDb))),
    maxNoiseRmsGrowthDb: round(maximum(valid.flatMap(scene => scene.silent100ms.map(metric => metric.noiseRmsGrowthDb)))),
    maxNoisePeakGrowthDb: round(maximum(valid.flatMap(scene => scene.silent100ms.map(metric => metric.noisePeakGrowthDb)))),
  }
}

async function verifyFrozenInputs(protocol) {
  for (const [path, hash] of Object.entries(protocol.sources)) {
    if (await hashFile(resolve(REPO, path)) !== hash) throw new Error(`Frozen source changed: ${path}`)
  }
  for (const [path, hash] of Object.entries(protocol.preservation.optimizedSources)) {
    if (await hashFile(resolve(REPO, path)) !== hash) throw new Error(`Preserved optimized source changed: ${path}`)
  }
  for (const [path, hash] of [
    [protocol.baseline.modelPath, protocol.baseline.modelSha256],
    [protocol.baseline.sidecarPath, protocol.baseline.sidecarSha256],
    [protocol.baseline.pauseVadPath, protocol.baseline.pauseVadSha256],
  ]) if (await hashFile(path) !== hash) throw new Error(`Frozen model changed: ${path}`)
  for (const corpus of protocol.corpora) {
    if (await hashFile(corpus.manifestPath) !== corpus.manifestSha256) throw new Error(`Corpus manifest changed: ${corpus.name}`)
    for (const scene of corpus.cases) {
      for (const field of ['input', 'reference', 'target']) {
        if (await hashFile(scene[field]) !== scene.sourceHashes[field]) throw new Error(`Corpus source changed: ${scene.id}/${field}`)
      }
      if (scene.echo && await hashFile(scene.echo) !== scene.sourceHashes.echo) throw new Error(`Corpus echo changed: ${scene.id}`)
    }
  }
  const v1Bytes = await readFile(resolve(V1_OUT, 'protocol.json'))
  if (sha(v1Bytes) !== protocol.v1Comparison.protocolSha256) throw new Error('V1 comparison protocol changed')
}

async function buildIntegrityReport(protocol, run, scenes, ablationRun = null) {
  await verifyFrozenInputs(protocol)
  const expected = protocol.corpora.flatMap(corpus => corpus.cases)
  const byId = new Map(run.rows.map(row => [row.id, row]))
  const checkedFiles = {}, sidechain = [], evidence = []
  for (const scene of expected) {
    const row = byId.get(scene.id)
    if (!row || row.runtimeFailure) throw new Error(`Missing/failed run row: ${scene.id}`)
    for (const suffix of ['aec', 'raw-mic', 'reference', 'baseline', 'candidate']) {
      const name = `${scene.id}--${suffix}.wav`
      const path = resolve(OUT, 'audio', name)
      if (await hashFile(path) !== row.files[name]) throw new Error(`Run audio hash mismatch: ${name}`)
      await verifiedWave(path, row.files[name], scene.samples)
      checkedFiles[name] = row.files[name]
    }
    const evidencePath = resolve(OUT, 'evidence', row.evidenceFile)
    if (await hashFile(evidencePath) !== row.evidenceSha256) throw new Error(`Evidence hash mismatch: ${scene.id}`)
    const evidenceDocument = await loadJson(evidencePath)
    if (evidenceDocument.blocks !== row.sidechainIntegrity.evidenceBlocks
      || evidenceDocument.evidence.length !== evidenceDocument.blocks) throw new Error(`Evidence clock mismatch: ${scene.id}`)
    evidence.push({ id: scene.id, blocks: evidenceDocument.blocks, sha256: row.evidenceSha256 })
    const input = await sourceWave(scene.input, scene.sourceHashes.input)
    const reference = await sourceWave(scene.reference, scene.sourceHashes.reference)
    const raw = await verifiedWave(resolve(OUT, 'audio', `${scene.id}--raw-mic.wav`), row.files[`${scene.id}--raw-mic.wav`], scene.samples)
    const ref = await verifiedWave(resolve(OUT, 'audio', `${scene.id}--reference.wav`), row.files[`${scene.id}--reference.wav`], scene.samples)
    const rawBitExact = raw.every((value, index) => Object.is(value, input[index]))
    const referenceBitExact = ref.every((value, index) => Object.is(value, reference[index]))
    if (!rawBitExact || !referenceBitExact) throw new Error(`Sidechain identity failed: ${scene.id}`)
    sidechain.push({ id: scene.id, rawMicBitExact: rawBitExact, referenceBitExact: referenceBitExact,
      bridgeSamples: row.sidechainIntegrity.bridgeSamples, restorationAlignmentSamples: row.sidechainIntegrity.restorationAlignmentSamples })
  }
  let ablation = null
  if (ablationRun) {
    if (!ablationRun.complete) throw new Error('Ablation run is incomplete')
    const checked = []
    for (const row of ablationRun.rows) {
      for (const [kind, name] of Object.entries(row.files)) {
        const path = resolve(OUT, 'ablation-audio', name)
        const hash = await hashFile(path)
        if (kind === 'candidate' && row.candidateSha256 && hash !== row.candidateSha256) throw new Error(`Ablation hash mismatch: ${name}`)
        if (kind === 'aec' && row.aecSha256 && hash !== row.aecSha256) throw new Error(`Ablation AEC hash mismatch: ${name}`)
        checked.push({ id: row.id, variant: row.variant, kind, name, sha256: hash })
      }
    }
    ablation = { rows: ablationRun.rows.length, files: checked, alpha09PatchParity: ablationRun.alpha09PatchParity }
  }
  return {
    schema: 'aec-shadow-v2-integrity-v1', checkedAtUtc: new Date().toISOString(), status: 'PASS',
    protocolSha256: run.protocolSha256, runSha256: sha(await readFile(resolve(OUT, 'run.json'))),
    sourceHashChecks: Object.keys(protocol.sources).length, corpusScenes: expected.length,
    mainAudioFiles: Object.keys(checkedFiles).length, mainAudioHashes: checkedFiles,
    sidechain, evidence, ablation,
    finalHoldoutUsed: false, productionModified: false, modelWeightsModified: false,
    optimizedCandidateFilesUsed: false, browserHarnessModified: false,
  }
}

async function compareV1(protocol, run, scenes, summary) {
  const v1Summary = await loadJson(resolve(V1_OUT, 'summary.json'))
  const v1Metrics = await loadJson(resolve(V1_OUT, 'per-scene-metrics.json'))
  const v1Run = await loadJson(resolve(V1_OUT, 'run.json'))
  const v1ById = new Map(v1Metrics.scenes.map(scene => [scene.id, scene]))
  const v1RunById = new Map(v1Run.rows.map(row => [row.id, row]))
  const runById = new Map(run.rows.map(row => [row.id, row]))
  const fields = [
    ['doubleTalkImprovementDb', 'Double-talk improvement, dB', 'higher'],
    ['worst100msImprovementDb', 'Worst 100 ms improvement, dB', 'higher'],
    ['worstWholeImprovementDb', 'Worst whole improvement, dB', 'higher'],
    ['minimumProjectedVoiceGainDb', 'Minimum projected voice gain, dB', 'higher'],
    ['echoEarlyErleDb', 'Early echo-only ERLE, dB', 'higher'],
    ['echoLateErleDb', 'Late echo-only ERLE, dB', 'higher'],
    ['releaseLagSeconds', 'Disappearance release lag, s', 'lower'],
    ['postErleDb', 'Disappearance post ERLE, dB', 'higher'],
    ['maxNoiseRmsGrowthDb', 'Max target-silent RMS growth, dB', 'lower'],
    ['maxNoisePeakGrowthDb', 'Max target-silent peak growth, dB', 'lower'],
    ['aecP95Ms', 'AEC p95, ms', 'lower'],
    ['aecP99Ms', 'AEC p99, ms', 'lower'],
    ['smartnetP95Ratio', 'SmartNet p95 ratio', 'lower'],
  ]
  const perScene = scenes.map(scene => {
    const previous = v1ById.get(scene.id)
    if (!previous) throw new Error(`V1 scene missing: ${scene.id}`)
    const currentCsv = csvRow(scene), previousCsv = csvRow(previous)
    const deltas = {}
    for (const [field] of fields) deltas[field] = Number.isFinite(currentCsv[field]) && Number.isFinite(previousCsv[field])
      ? round(currentCsv[field] - previousCsv[field]) : null
    const currentBaseline = runById.get(scene.id).files[`${scene.id}--baseline.wav`]
    const previousBaseline = v1RunById.get(scene.id).files[`${scene.id}--baseline.wav`]
    return { id: scene.id, corpus: scene.corpus, condition: scene.condition, group: scene.group, pathClass: scene.pathClass,
      baselineBitExact: currentBaseline === previousBaseline, currentBaselineSha256: currentBaseline, v1BaselineSha256: previousBaseline,
      v1: Object.fromEntries(fields.map(([field]) => [field, previousCsv[field]])),
      v2: Object.fromEntries(fields.map(([field]) => [field, currentCsv[field]])), deltaV2MinusV1: deltas }
  })
  const aggregateFields = [
    ['noEchoExact', 'No-echo exact', 'higher'], ['directDoubleTalkMinDb', 'Direct double-talk min, dB', 'higher'],
    ['directDoubleTalkMedianDb', 'Direct double-talk median, dB', 'higher'], ['roomDoubleTalkMinDb', 'Room double-talk min, dB', 'higher'],
    ['roomDoubleTalkMedianDb', 'Room double-talk median, dB', 'higher'], ['directEchoErleMinDb', 'Direct echo ERLE min, dB', 'higher'],
    ['roomEchoErleMinDb', 'Room echo ERLE min, dB', 'higher'], ['disappearanceLagMaxSeconds', 'Disappearance lag max, s', 'lower'],
    ['disappearancePostErleMinDb', 'Disappearance post ERLE min, dB', 'higher'], ['maxNoiseRmsGrowthDb', 'Max noise RMS growth, dB', 'lower'],
    ['maxNoisePeakGrowthDb', 'Max noise peak growth, dB', 'lower'], ['aecWorstP95Ms', 'AEC worst p95, ms', 'lower'],
    ['aecWorstP99Ms', 'AEC worst p99, ms', 'lower'], ['smartnetP95RatioMax', 'SmartNet p95 ratio max', 'lower'],
  ]
  const v2Lookup = {
    noEchoExact: summary.noEchoExact, directDoubleTalkMinDb: summary.directDoubleTalkMinDb,
    directDoubleTalkMedianDb: summary.directDoubleTalkMedianDb, roomDoubleTalkMinDb: summary.roomDoubleTalkMinDb,
    roomDoubleTalkMedianDb: summary.roomDoubleTalkMedianDb, directEchoErleMinDb: summary.directEchoErleMinDb,
    roomEchoErleMinDb: summary.roomEchoErleMinDb, disappearanceLagMaxSeconds: summary.disappearanceLagMaxSeconds,
    disappearancePostErleMinDb: summary.disappearancePostErleMinDb, maxNoiseRmsGrowthDb: summary.maxNoiseRmsGrowthDb,
    maxNoisePeakGrowthDb: summary.maxNoisePeakGrowthDb, aecWorstP95Ms: summary.aecWorstP95Ms,
    aecWorstP99Ms: summary.aecWorstP99Ms, smartnetP95RatioMax: summary.smartnetP95RatioMax,
  }
  const aggregates = aggregateFields.map(([field, label, direction]) => ({ field, label, direction,
    v1: v1Summary[field] ?? null, v2: v2Lookup[field] ?? null,
    deltaV2MinusV1: Number.isFinite(v1Summary[field]) && Number.isFinite(v2Lookup[field]) ? round(v2Lookup[field] - v1Summary[field]) : null }))
  return {
    schema: 'aec-shadow-v2-v1-comparison-v1', v1ProtocolSha256: protocol.v1Comparison.protocolSha256,
    v2ProtocolSha256: run.protocolSha256, sameSceneIds: perScene.length === v1ById.size && perScene.every(row => v1ById.has(row.id)),
    baselineBitExactScenes: perScene.filter(row => row.baselineBitExact).length, baselineTotalScenes: perScene.length,
    aggregates, perScene,
  }
}

function baseCondition(condition) {
  return String(condition).replace(/-quiet$/, '')
}

function disappearanceMetric(scene, row, input, target, echo, aec, baseline, candidate, protocol) {
  let echoEndSample = 0
  if (echo) {
    for (let i = 0; i < echo.length; i++) if (Math.abs(echo[i]) > protocol.windows.targetSilencePeakThreshold) echoEndSample = i + 1
  } else if (baseCondition(scene.condition) === 'echo-disappears') {
    for (let i = 0; i < input.length; i++) if (Math.abs(input[i] - target[i]) > protocol.windows.targetSilencePeakThreshold) echoEndSample = i + 1
  }
  if (!echoEndSample) return { releaseLagSeconds: null, postErleDb: null }
  const sourceBlock = Math.ceil(echoEndSample / HOP)
  const streamStartBlock = sourceBlock + 1
  const streamEndBlock = Math.ceil(protocol.windows.disappearancePost[1] * RATE / HOP) + 1
  const identity = new Set(row.aec?.identityBlockIndices ?? [])
  let releaseBlock = null
  for (let block = streamStartBlock; block <= streamEndBlock; block++) {
    let sustained = true
    for (let at = block; at <= streamEndBlock; at++) if (!identity.has(at)) { sustained = false; break }
    if (sustained) { releaseBlock = block; break }
  }
  const pre = windowMetric('pre-echo', ...protocol.windows.disappearancePreEcho, input, target, echo, aec, baseline, candidate, protocol)
  const post = windowMetric('post', ...protocol.windows.disappearancePost, input, target, echo, aec, baseline, candidate, protocol)
  const releaseOutputSample = releaseBlock === null ? null : (releaseBlock + 1) * HOP
  const echoEndStreamSample = echoEndSample + HOP
  return {
    releaseLagSeconds: releaseOutputSample === null ? null : (releaseOutputSample - echoEndStreamSample) / RATE,
    postErleDb: pre.inputErrorRms > protocol.windows.activeTargetRmsThreshold ? ratioDb(pre.inputErrorRms, post.aecErrorRms) : null,
  }
}

async function scoreAblationRow(scene, mainRow, row, protocol) {
  if (row.runtimeFailure) return { id: scene.id, variant: row.variant, runtimeFailure: row.runtimeFailure, metricsAvailable: false }
  const input = await sourceWave(scene.input, scene.sourceHashes.input)
  const target = await sourceWave(scene.target, scene.sourceHashes.target)
  let echo = null
  if (scene.echo) echo = await sourceWave(scene.echo, scene.sourceHashes.echo)
  else if (baseCondition(scene.condition) === 'echo-only') echo = input
  const aecName = row.files.aec ?? `${scene.id}--aec.wav`
  const aecPath = row.files.aec ? resolve(OUT, 'ablation-audio', aecName) : resolve(OUT, 'audio', aecName)
  const aecHash = row.files.aec ? row.aecSha256 : mainRow.files[aecName]
  const aec = await verifiedWave(aecPath, aecHash, input.length)
  const baseline = await verifiedWave(resolve(OUT, 'audio', `${scene.id}--baseline.wav`), mainRow.files[`${scene.id}--baseline.wav`], input.length)
  const candidate = await verifiedWave(resolve(OUT, 'ablation-audio', row.files.candidate), row.candidateSha256, input.length)
  const active100ms = [], silent100ms = []
  const step = protocol.windows.shortWindowHopSeconds
  for (let start = 0; start + step <= scene.seconds + 1e-9; start += step) {
    const metric = windowMetric('100ms', start, start + step, input, target, echo, aec, baseline, candidate, protocol)
    if (metric.targetActive) active100ms.push(metric)
    if (metric.targetSilent) silent100ms.push(metric)
  }
  const whole = []
  for (const [label, range] of [['full-recording', [0, scene.seconds]], ['whole-phrase', protocol.windows.nearSpeechWhole], ['late-speech', protocol.windows.lateSpeech]]) {
    if (range[1] > scene.seconds + 1e-9) continue
    const metric = windowMetric(label, ...range, input, target, echo, aec, baseline, candidate, protocol)
    if (metric.targetActive) whole.push(metric)
  }
  const doubleTalk = windowMetric('double-talk', ...protocol.windows.doubleTalk, input, target, echo, aec, baseline, candidate, protocol)
  const echoWindows = []
  for (const range of protocol.windows.echoOnly) {
    if (range[1] > scene.seconds + 1e-9) continue
    const metric = windowMetric('echo-only', ...range, input, target, echo, aec, baseline, candidate, protocol)
    if (metric.targetSilent) echoWindows.push(metric)
  }
  const noEcho = scene.group === 'no-echo' ? {
    rawBitExact: aec.every((value, index) => Object.is(value, input[index])),
    finalBitExact: candidate.every((value, index) => Object.is(value, baseline[index])),
  } : null
  return {
    id: scene.id, variant: row.variant, corpus: scene.corpus, condition: scene.condition, group: scene.group, pathClass: scene.pathClass,
    quiet: scene.quiet, runtimeFailure: null, metricsAvailable: true, noEcho, doubleTalk, whole, active100ms, silent100ms, echoWindows,
    echoOnlyEligible: scene.echoPresent && !['colored-noise', 'harmonic-fan', 'recorded-click-soft', 'recorded-click-strong', 'nonlinear-echo-only'].includes(baseCondition(scene.condition)),
    disappearance: scene.group === 'disappears' ? disappearanceMetric(scene, row, input, target, echo, aec, baseline, candidate, protocol) : null,
    worst100msImprovementDb: minimum(active100ms.map(metric => metric.fullErrorImprovementDb)),
    worstWholeImprovementDb: minimum(whole.map(metric => metric.fullErrorImprovementDb)),
    minimumProjectedVoiceGainDb: minimum([...active100ms, ...whole].map(metric => metric.candidateProjectedVoiceGainDb)),
    maxNoiseRmsGrowthDb: maximum(silent100ms.map(metric => metric.noiseRmsGrowthDb)),
    maxNoisePeakGrowthDb: maximum(silent100ms.map(metric => metric.noisePeakGrowthDb)),
    aecP95Ms: row.aec?.p95Ms ?? null, aecP99Ms: row.aec?.p99Ms ?? null,
    candidateSmartnetP95Ms: row.candidateSmartnet?.inferenceP95Ms ?? null,
    baselineSmartnetP95Ms: row.baselineSmartnet?.inferenceP95Ms ?? null,
    smartnetP95Ratio: row.baselineSmartnet?.inferenceP95Ms > 0 ? row.candidateSmartnet.inferenceP95Ms / row.baselineSmartnet.inferenceP95Ms : null,
    restoration: row.candidateSmartnet?.restoration ?? null,
  }
}

async function scoreAblations(protocol, run, mainScenes) {
  const ablationRun = await loadJson(resolve(OUT, 'ablation-run.json')).catch(() => null)
  if (!ablationRun) return { ablationRun: null, metrics: null, summary: null }
  if (ablationRun.protocolSha256 !== run.protocolSha256 || !ablationRun.complete) throw new Error('Ablation run identity/completeness mismatch')
  const sceneMap = new Map(protocol.corpora.flatMap(corpus => corpus.cases).map(scene => [scene.id, scene]))
  const mainRowMap = new Map(run.rows.map(row => [row.id, row]))
  const metrics = []
  for (const row of ablationRun.rows) metrics.push(await scoreAblationRow(sceneMap.get(row.id), mainRowMap.get(row.id), row, protocol))
  const ids = new Set(ablationRun.sceneIds)
  const mainSubset = mainScenes.filter(scene => ids.has(scene.id))
  const mainAggregate = aggregate(mainSubset)
  const variants = ablationRun.variants.map(variant => {
    const rows = metrics.filter(metric => metric.variant === variant.id)
    const result = aggregate(rows)
    const deltas = {}
    for (const key of Object.keys(mainAggregate)) {
      if (typeof mainAggregate[key] === 'number' && typeof result[key] === 'number') deltas[key] = round(result[key] - mainAggregate[key])
      else deltas[key] = null
    }
    return { variant: variant.id, alpha: variant.alpha, coldLock: variant.coldLock, sidechain: variant.sidechain, ...result, deltaVersusMainV2: deltas }
  })
  const summary = {
    schema: 'aec-shadow-v2-ablation-summary-v1', protocolSha256: run.protocolSha256,
    sceneIds: ablationRun.sceneIds, mainSubset: mainAggregate, variants,
    alpha09PatchParity: ablationRun.alpha09PatchParity,
    acceptanceUse: 'Diagnostic only. No ablation can weaken or replace a main gate.',
  }
  const rows = metrics.map(metric => ({
    id: metric.id, variant: metric.variant, condition: metric.condition, group: metric.group, pathClass: metric.pathClass,
    runtimeFailure: metric.runtimeFailure, metricsAvailable: metric.metricsAvailable,
    noEchoRawBitExact: metric.noEcho?.rawBitExact ?? null, noEchoFinalBitExact: metric.noEcho?.finalBitExact ?? null,
    doubleTalkImprovementDb: metric.doubleTalk?.fullErrorImprovementDb ?? null,
    worst100msImprovementDb: metric.worst100msImprovementDb ?? null, worstWholeImprovementDb: metric.worstWholeImprovementDb ?? null,
    minimumProjectedVoiceGainDb: metric.minimumProjectedVoiceGainDb ?? null,
    echoEarlyErleDb: metric.echoWindows?.[0]?.echoOnlyErleDb ?? null, echoLateErleDb: metric.echoWindows?.[1]?.echoOnlyErleDb ?? null,
    releaseLagSeconds: metric.disappearance?.releaseLagSeconds ?? null, postErleDb: metric.disappearance?.postErleDb ?? null,
    maxNoiseRmsGrowthDb: metric.maxNoiseRmsGrowthDb ?? null, maxNoisePeakGrowthDb: metric.maxNoisePeakGrowthDb ?? null,
    aecP95Ms: metric.aecP95Ms ?? null, aecP99Ms: metric.aecP99Ms ?? null, smartnetP95Ratio: metric.smartnetP95Ratio ?? null,
  }))
  const columns = Object.keys(rows[0] ?? {})
  const csv = [columns.join(','), ...rows.map(row => columns.map(column => csvValue(row[column])).join(','))].join('\n') + '\n'
  await writeFile(resolve(OUT, 'ablation-metrics.json'), json({ protocolSha256: run.protocolSha256, scenes: metrics }))
  await writeFile(resolve(OUT, 'ablation-metrics.csv'), csv)
  await writeFile(resolve(OUT, 'ablation-summary.json'), json(summary))
  return { ablationRun, metrics, summary }
}

function format(value) {
  return Number.isFinite(value) ? String(round(value, 6)) : 'n/a'
}

async function buildReport(protocol, run, scenes, gates, summary, comparison, ablation, integrity) {
  const lines = [
    '# AEC shadow-v2 — offline go/no-go — 30.11.2026', '',
    `**Решение: ${summary.decision}.** Offline numeric decision: **${summary.numericDecision}**. Production-тракт, веса, v1-артефакты, browser harness и CPU-optimized файлы не изменялись; commit/push не выполнялись.`, '',
    '## Замороженный протокол', '',
    `- SHA-256 протокола: \`${run.protocolSha256}\``,
    `- Кандидат: \`shared-selected-delay-return-v2.ts\`, SHA-256 \`${protocol.candidate.sha256}\``,
    `- База: \`${protocol.baseline.model}\`, \`protect12-bounded-v1\`, \`pauseSuppression: true\``,
    `- SHA-256 модели: \`${protocol.baseline.modelSha256}\``,
    `- SHA-256 sidecar: \`${protocol.baseline.sidecarSha256}\``,
    `- SHA-256 Silero VAD: \`${protocol.baseline.pauseVadSha256}\``,
    '- Sidechain: AEC/raw mic/reference, все три канала и evidence задержаны ровно на 480 samples; common prefix 480; total compensation 960; SmartNet synthesis alignment 304; tail 1 s.',
    `- Restoration: alpha ${protocol.restoration.alpha}, attack 2 blocks, release 4 blocks; target читает только scorer после inference.`, '',
    '## Corpus', '', '| Манифест | Сцен |', '|---|---:|',
    ...protocol.corpora.map(corpus => `| ${corpus.name} | ${corpus.cases.length} |`),
    `| Всего | ${scenes.length} |`, '',
    `Условия: ${protocol.coverage.conditions.join(', ')}. Final holdout не использовался.`, '',
    '## Неизменные v1 gates', '', '| Проверка | Результат | Наблюдение | Порог | Сбоев |', '|---|---|---:|---:|---:|',
    ...gates.map(item => `| ${item.label} | ${item.passed ? 'PASS' : 'FAIL'} | ${item.observed ?? 'n/a'} | ${item.threshold} | ${item.failureCount} |`), '',
    '### Обязательные gates вне offline-области', '', '| Проверка | Статус | Причина |', '|---|---|---|',
    ...(protocol.mandatoryUnevaluatedGates ?? []).map(item => `| ${item.label} | NOT-EVALUATED | ${item.reason} |`), '',
    'Итоговый GO требует прохождения и offline-гейтов, и обязательных browser/runtime/reset/physical gates. Любой NOT-EVALUATED означает NO-GO для полного shadow-v2.', '',
    '## Ключевые метрики v2', '',
    `- No-echo: ${summary.noEchoExact}/${summary.noEchoTotal} побитово точных AEC и final A/B.`,
    `- Direct double-talk: min/median ${summary.directDoubleTalkMinDb} / ${summary.directDoubleTalkMedianDb} дБ.`,
    `- Room double-talk: min/median ${summary.roomDoubleTalkMinDb} / ${summary.roomDoubleTalkMedianDb} дБ.`,
    `- Direct echo-only ERLE: min ${summary.directEchoErleMinDb} дБ; room: min ${summary.roomEchoErleMinDb} дБ.`,
    `- Disappearance lag: max ${summary.disappearanceLagMaxSeconds} с; post ERLE: min ${summary.disappearancePostErleMinDb} дБ.`,
    `- Target-silent 100 ms: max RMS growth ${summary.maxNoiseRmsGrowthDb} дБ; max peak growth ${summary.maxNoisePeakGrowthDb} дБ.`,
    `- AEC timing текущей policy v2: worst scene p95 ${summary.aecWorstP95Ms} ms, p99 ${summary.aecWorstP99Ms} ms.`,
    `- SmartNet p95 ratio: max ${summary.smartnetP95RatioMax}.`,
    `- Restoration: eligible ${summary.restoration.eligibleBlocks}, restored ${summary.restoration.restoredBlocks}, zeroed ${summary.restoration.zeroedBlocks} blocks; max weight ${summary.restoration.maxWeight}.`, '',
    '## Сравнение с v1', '',
    `- Baseline A/B WAV побитово совпали с v1: ${comparison.baselineBitExactScenes}/${comparison.baselineTotalScenes}.`,
    `- IDs сцен совпадают: ${comparison.sameSceneIds ? 'да' : 'нет'}.`, '',
    '| Метрика | v1 | v2 | Δ v2−v1 | Лучше |', '|---|---:|---:|---:|---|',
    ...comparison.aggregates.map(item => `| ${item.label} | ${format(item.v1)} | ${format(item.v2)} | ${format(item.deltaV2MinusV1)} | ${item.direction === 'higher' ? 'больше' : 'меньше'} |`), '',
    '## CPU acceptance', '',
    `- Текущая policy v2 измерена в main run и отдельном benchmark: \`cpu-current-policy.json\`.`,
    `- Dedicated benchmark p95/p99: ${format(summary.cpuBenchmark?.currentPolicy?.p95Ms)} / ${format(summary.cpuBenchmark?.currentPolicy?.p99Ms)} ms; gate ${summary.cpuBenchmark?.currentPolicy?.candidateOnlyGate ? 'PASS' : 'FAIL'}.`,
    '- Optimized-CPU acceptance: **NOT-EVALUATED**. optimized-файлы не использовались и не считаются доказательством для v2.', '',
    '## Ablations', '',
  ]
  if (ablation.summary) {
    lines.push(`Фиксированный subset: ${ablation.summary.sceneIds.length} сцен, объявлен до inference. Alpha .9 patch parity: ${ablation.summary.alpha09PatchParity?.every(row => row.bitExact) ? 'PASS' : 'FAIL'}.`, '',
      '| Вариант | Direct min dB | Room min dB | Worst 100 ms dB | Direct ERLE min dB | Room ERLE min dB | Max noise RMS dB |', '|---|---:|---:|---:|---:|---:|---:|',
      ...ablation.summary.variants.map(item => `| ${item.variant} | ${format(item.directDoubleTalkMinDb)} | ${format(item.roomDoubleTalkMinDb)} | ${format(item.worst100msImprovementMinDb)} | ${format(item.directEchoErleMinDb)} | ${format(item.roomEchoErleMinDb)} | ${format(item.maxNoiseRmsGrowthDb)} |`), '')
  } else lines.push('Ablations не запускались.', '')
  lines.push('## Наиболее существенные сбои', '')
  const failures = gates.filter(item => !item.passed).flatMap(item => item.failures.map(failure => ({ gate: item.id, ...failure })))
  if (!failures.length) lines.push('Нет численных сбоев offline-гейтов.')
  else for (const failure of failures.slice(0, 30)) lines.push(`- ${failure.gate}: ${JSON.stringify(failure)}`)
  lines.push('', '## Integrity', '',
    `- Статус: **${integrity.status}**; source hashes ${integrity.sourceHashChecks}; corpus scenes ${integrity.corpusScenes}; main WAV files ${integrity.mainAudioFiles}.`,
    `- Sidechain raw/reference bit-exact: ${integrity.sidechain.filter(row => row.rawMicBitExact && row.referenceBitExact).length}/${integrity.sidechain.length}.`,
    `- Evidence files: ${integrity.evidence.length}; final holdout used: ${integrity.finalHoldoutUsed}.`, '',
    '## Границы', '',
    '- Это офлайн-повтор текущей neural-стадии SmartNet с завершённым pause envelope и research-only restoration v2, а не полный звонок.',
    '- Нет реального AudioWorklet/Worker scheduling, браузерного deadline, codec/RTP, физического микрофона, native capture AEC, внешнего звонка или device-профилей.',
    '- Timing измерен в Node на этом ПК и не сертифицирует realtime budget на устройствах.',
    '- Runtime patches для alpha/cold-lock ablations являются harness-only, применяются только в ablation pass и восстанавливаются в finally; основной candidate использует неизменённые v2 policy файлы.',
    '- Полный numeric pass не был бы automatic rollout; физическое/браузерное независимое тестирование осталось бы обязательным.', '',
    '## Артефакты', '',
    '- `protocol.json`, `protocol.sha256`, `frozen-sources.json`, `ablation-plan.json`',
    '- `run.json`, `progress.json`, `audio/*.wav`, `evidence/*.json`',
    '- `per-scene-metrics.json`, `per-scene-metrics.csv`, `gate-results.json`, `summary.json`, `report.md`',
    '- `v1-comparison.json`, `integrity-report.json`, `cpu-current-policy.json`, `unit-tests.json`',
    '- `ablation-run.json`, `ablation-audio/*.wav`, `ablation-metrics.json`, `ablation-metrics.csv`, `ablation-summary.json`',
    '- `artifact-hashes.json`', '')
  return lines.join('\n')
}

async function scoreAll() {
  const protocolBytes = await readFile(resolve(OUT, 'protocol.json'))
  const protocolHash = (await readFile(resolve(OUT, 'protocol.sha256'), 'utf8')).trim()
  if (sha(protocolBytes) !== protocolHash) throw new Error('Protocol hash mismatch before scoring')
  const protocol = JSON.parse(protocolBytes.toString('utf8'))
  const run = await loadJson(resolve(OUT, 'run.json'))
  if (run.protocolSha256 !== protocolHash) throw new Error('Run uses another protocol')
  const expected = protocol.corpora.flatMap(corpus => corpus.cases)
  if (run.rows.length !== expected.length || new Set(run.rows.map(row => row.id)).size !== expected.length) throw new Error('Incomplete/mixed scene rows')
  const byId = new Map(run.rows.map(row => [row.id, row]))
  const scenes = []
  for (const scene of expected) scenes.push(await scoreScene(scene, byId.get(scene.id), protocol))
  const gates = buildGates(protocol, run, scenes)
  const valid = scenes.filter(scene => scene.metricsAvailable)
  const restorationRows = valid.map(scene => scene.candidateSmartnetStats?.restoration).filter(Boolean)
  const restoration = {
    scenes: restorationRows.length,
    eligibleBlocks: restorationRows.reduce((sum, row) => sum + row.eligibleBlocks, 0),
    guardedBlocks: restorationRows.reduce((sum, row) => sum + row.guardedBlocks, 0),
    restoredBlocks: restorationRows.reduce((sum, row) => sum + row.restoredBlocks, 0),
    zeroedBlocks: restorationRows.reduce((sum, row) => sum + row.zeroedBlocks, 0),
    maxWeight: maximum(restorationRows.map(row => row.maxWeight)),
  }
  const unitTests = await loadJson(resolve(OUT, 'unit-tests.json')).catch(() => null)
  const cpuBenchmark = await loadJson(resolve(OUT, 'cpu-current-policy.json')).catch(() => null)
  const numericPassed = gates.every(item => item.passed)
  const unevaluatedGates = (protocol.mandatoryUnevaluatedGates ?? []).map(item => ({ ...item, status: 'NOT-EVALUATED', passed: false }))
  const optimizedCpuGate = { id: 'optimized-v2-cpu', status: 'NOT-EVALUATED', passed: false, reason: protocol.cpuAcceptance.optimizedReason }
  const allPassed = numericPassed && unevaluatedGates.length === 0 && optimizedCpuGate.passed
  const summary = {
    schema: 'aec-shadow-v2-summary-v1', experiment: protocol.experiment, protocolSha256: protocolHash,
    runSha256: sha(await readFile(resolve(OUT, 'run.json'))), decision: allPassed ? 'GO' : 'NO-GO',
    numericDecision: numericPassed ? 'GO' : 'NO-GO', allPredeclaredOfflineGatesPassed: numericPassed,
    allPredeclaredGatesPassed: allPassed, unevaluatedMandatoryGates: unevaluatedGates, optimizedCpuGate,
    productionModified: false, modelWeightsModified: false, finalHoldoutUsed: false, promotionEligible: false,
    sceneCount: scenes.length, runtimeFailures: run.failures.length,
    noEchoTotal: valid.filter(scene => scene.group === 'no-echo').length,
    noEchoExact: valid.filter(scene => scene.group === 'no-echo' && scene.noEcho?.rawBitExact && scene.noEcho?.finalBitExact).length,
    directDoubleTalkMinDb: round(minimum(valid.filter(scene => scene.group === 'direct').map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    directDoubleTalkMedianDb: round(median(valid.filter(scene => scene.group === 'direct').map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    roomDoubleTalkMinDb: round(minimum(valid.filter(scene => scene.group === 'room').map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    roomDoubleTalkMedianDb: round(median(valid.filter(scene => scene.group === 'room').map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    directEchoErleMinDb: round(minimum(valid.filter(scene => scene.echoOnlyEligible).flatMap(scene => scene.echoWindows.map(metric => ({ ...metric, pathClass: scene.pathClass }))).filter(metric => metric.pathClass === 'direct').map(metric => metric.echoOnlyErleDb))),
    roomEchoErleMinDb: round(minimum(valid.filter(scene => scene.echoOnlyEligible).flatMap(scene => scene.echoWindows.map(metric => ({ ...metric, pathClass: scene.pathClass }))).filter(metric => metric.pathClass === 'room').map(metric => metric.echoOnlyErleDb))),
    disappearanceLagMaxSeconds: round(maximum(valid.filter(scene => scene.group === 'disappears').map(scene => scene.disappearance?.releaseLagSeconds))),
    disappearancePostErleMinDb: round(minimum(valid.filter(scene => scene.group === 'disappears').map(scene => scene.disappearance?.postErleDb))),
    maxNoiseRmsGrowthDb: round(maximum(valid.flatMap(scene => scene.silent100ms.map(metric => metric.noiseRmsGrowthDb)))),
    maxNoisePeakGrowthDb: round(maximum(valid.flatMap(scene => scene.silent100ms.map(metric => metric.noisePeakGrowthDb)))),
    aecWorstP95Ms: round(maximum(valid.map(scene => scene.aecP95Ms))), aecWorstP99Ms: round(maximum(valid.map(scene => scene.aecP99Ms))),
    smartnetP95RatioMax: round(maximum(valid.map(scene => scene.smartnetP95Ratio))),
    restoration, cpuBenchmark, unitTests, missingCoverage: protocol.coverage.missing, boundary: run.boundary,
  }
  const comparison = await compareV1(protocol, run, scenes, summary)
  const ablation = await scoreAblations(protocol, run, scenes)
  const integrity = await buildIntegrityReport(protocol, run, scenes, ablation.ablationRun)
  const rows = scenes.map(csvRow)
  const columns = Object.keys(rows[0] ?? {})
  const csv = [columns.join(','), ...rows.map(row => columns.map(column => csvValue(row[column])).join(','))].join('\n') + '\n'
  const report = await buildReport(protocol, run, scenes, gates, summary, comparison, ablation, integrity)
  await writeFile(resolve(OUT, 'per-scene-metrics.json'), json({ protocolSha256: protocolHash, runSha256: summary.runSha256, scenes }))
  await writeFile(resolve(OUT, 'per-scene-metrics.csv'), csv)
  await writeFile(resolve(OUT, 'gate-results.json'), json({ protocolSha256: protocolHash, gates, unevaluatedGates, optimizedCpuGate, numericPassed, allPassed }))
  await writeFile(resolve(OUT, 'summary.json'), json(summary))
  await writeFile(resolve(OUT, 'v1-comparison.json'), json(comparison))
  await writeFile(resolve(OUT, 'integrity-report.json'), json(integrity))
  await writeFile(resolve(OUT, 'report.md'), report)
  const artifactNames = [
    'protocol.json', 'protocol.sha256', 'frozen-sources.json', 'ablation-plan.json', 'run.json', 'progress.json',
    'per-scene-metrics.json', 'per-scene-metrics.csv', 'gate-results.json', 'summary.json', 'v1-comparison.json',
    'integrity-report.json', 'report.md', 'cpu-current-policy.json', 'unit-tests.json',
    'ablation-run.json', 'ablation-metrics.json', 'ablation-metrics.csv', 'ablation-summary.json',
  ]
  const artifacts = {}
  for (const name of artifactNames) {
    try { artifacts[name] = await hashFile(resolve(OUT, name)) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  await writeFile(resolve(OUT, 'artifact-hashes.json'), json(artifacts))
  console.log(json({ decision: summary.decision, numericDecision: summary.numericDecision, scenes: scenes.length,
    gates: gates.map(item => ({ id: item.id, passed: item.passed, observed: item.observed, failureCount: item.failureCount })),
    optimizedCpuGate, integrity: integrity.status }))
  if (!allPassed) process.exitCode = 2
}

scoreAll().catch(error => { console.error(error); process.exitCode = 1 })

import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readWav } from '../wav.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')
const OUT = resolve(REPO, process.env.AEC_SHADOW_OUTPUT ?? 'output/aec-shadow-v1-20261130-resume-4')
const RATE = 48_000
const HOP = 480
const FLOOR = 1e-20
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'

export function rms(samples) {
  if (!samples.length) return 0
  let sum = 0
  for (const value of samples) sum += value * value
  return Math.sqrt(sum / samples.length)
}

export function peak(samples) {
  let maximum = 0
  for (const value of samples) maximum = Math.max(maximum, Math.abs(value))
  return maximum
}

export function db(value) {
  return 20 * Math.log10(Math.max(Math.abs(Number(value)), FLOOR))
}

export function ratioDb(numerator, denominator) {
  const a = Math.max(Number(numerator), FLOOR)
  const b = Math.max(Number(denominator), FLOOR)
  return 20 * Math.log10(a / b)
}

export function percentile(values, fraction) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b)
  return sorted.length ? sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] : null
}

export function median(values) {
  return percentile(values, .5)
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

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

async function verifiedWave(path, expectedHash) {
  const bytes = await readFile(path)
  if (sha(bytes) !== expectedHash) throw new Error(`Output hash mismatch: ${path}`)
  const wave = readWav(bytes)
  if (wave.sampleRate !== RATE || !wave.samples.every(Number.isFinite)) throw new Error(`Invalid output WAV: ${path}`)
  return wave.samples
}

async function sourceWave(path, expectedHash) {
  const bytes = await readFile(path)
  if (sha(bytes) !== expectedHash) throw new Error(`Source hash mismatch: ${path}`)
  const wave = readWav(bytes)
  if (wave.sampleRate !== RATE || !wave.samples.every(Number.isFinite)) throw new Error(`Invalid source WAV: ${path}`)
  return wave.samples
}

function sliceRange(samples, start, end) {
  const lo = Math.max(0, Math.round(start * RATE))
  const hi = Math.min(samples.length, Math.round(end * RATE))
  return samples.subarray(lo, hi)
}

function projectedGain(target, output) {
  let ss = 0, sy = 0
  for (let i = 0; i < target.length; i++) { ss += target[i] * target[i]; sy += target[i] * output[i] }
  return ss > 1e-20 ? db(Math.abs(sy / ss)) : null
}

export function windowMetric(label, start, end, input, target, echo, aec, baseline, candidate, protocol) {
  const x = sliceRange(input, start, end)
  const s = sliceRange(target, start, end)
  const e = echo ? sliceRange(echo, start, end) : null
  const a = sliceRange(aec, start, end)
  const b = sliceRange(baseline, start, end)
  const c = sliceRange(candidate, start, end)
  let baselineError = 0, candidateError = 0, aecError = 0, rawError = 0
  for (let i = 0; i < s.length; i++) {
    baselineError += (b[i] - s[i]) ** 2
    candidateError += (c[i] - s[i]) ** 2
    aecError += (a[i] - s[i]) ** 2
    rawError += (x[i] - s[i]) ** 2
  }
  const n = Math.max(1, s.length)
  const baselineErrorRms = Math.sqrt(baselineError / n)
  const candidateErrorRms = Math.sqrt(candidateError / n)
  const aecErrorRms = Math.sqrt(aecError / n)
  const rawErrorRms = Math.sqrt(rawError / n)
  const baselineRms = rms(b), candidateRms = rms(c), inputRms = rms(x), aecRms = rms(a)
  const baselinePeak = peak(b), candidatePeak = peak(c), inputPeak = peak(x), aecPeak = peak(a)
  const targetRms = rms(s), targetPeak = peak(s), echoRms = e ? rms(e) : null
  const silent = targetPeak <= protocol.windows.targetSilencePeakThreshold
  return {
    label, start, end,
    targetRms, targetRmsDbfs: db(targetRms), targetPeak,
    targetActive: targetRms > protocol.windows.activeTargetRmsThreshold,
    targetSilent: silent,
    inputErrorRms: rawErrorRms,
    baselineErrorRms, candidateErrorRms, aecErrorRms,
    baselineErrorRmsDbfs: db(baselineErrorRms), candidateErrorRmsDbfs: db(candidateErrorRms),
    fullErrorImprovementDb: ratioDb(baselineErrorRms, candidateErrorRms),
    rawToAecErrorImprovementDb: ratioDb(rawErrorRms, aecErrorRms),
    baselineProjectedVoiceGainDb: projectedGain(s, b),
    candidateProjectedVoiceGainDb: projectedGain(s, c),
    aecProjectedVoiceGainDb: projectedGain(s, a),
    baselineRms, candidateRms, baselinePeak, candidatePeak,
    noiseRmsGrowthDb: ratioDb(candidateRms, baselineRms),
    noisePeakGrowthDb: ratioDb(candidatePeak, baselinePeak),
    rawAecRmsGrowthDb: ratioDb(aecRms, inputRms),
    rawAecPeakGrowthDb: ratioDb(aecPeak, inputPeak),
    echoRms,
    echoOnlyErleDb: silent && echoRms !== null && echoRms > protocol.windows.activeTargetRmsThreshold ? ratioDb(echoRms, aecRms) : null,
    finalEchoOnlyErleDb: silent && echoRms !== null && echoRms > protocol.windows.activeTargetRmsThreshold ? ratioDb(echoRms, candidateRms) : null,
  }
}

function baseCondition(condition) {
  return String(condition).replace(/-quiet$/, '')
}

function eligibleEchoOnly(scene) {
  const base = baseCondition(scene.condition)
  return scene.echoPresent && !['colored-noise', 'harmonic-fan', 'recorded-click-soft', 'recorded-click-strong', 'nonlinear-echo-only'].includes(base)
}

function disappearanceMetric(scene, row, input, target, aec, baseline, candidate, protocol) {
  const echo = scene._echoSamples ?? null
  let echoEndSample = 0
  if (scene.echo) {
    // The caller stores the decoded echo separately in scene._echoSamples.
    const samples = scene._echoSamples
    for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > protocol.windows.targetSilencePeakThreshold) echoEndSample = i + 1
  } else if (baseCondition(scene.condition) === 'echo-disappears') {
    for (let i = 0; i < input.length; i++) if (Math.abs(input[i] - target[i]) > protocol.windows.targetSilencePeakThreshold) echoEndSample = i + 1
  }
  if (!echoEndSample) return { releaseLagSeconds: null, postErleDb: null, postCascadeImprovementDb: null, echoEndSample: null }
  const sourceBlock = Math.ceil(echoEndSample / HOP)
  const streamStartBlock = sourceBlock + 1 // source audio starts after the common 480-sample bridge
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
    echoEndSample,
    echoEndSeconds: echoEndSample / RATE,
    releaseBlock,
    releaseOutputSample,
    releaseLagSeconds: releaseOutputSample === null ? null : (releaseOutputSample - echoEndStreamSample) / RATE,
    postErleDb: pre.inputErrorRms > protocol.windows.activeTargetRmsThreshold ? ratioDb(pre.inputErrorRms, post.aecErrorRms) : null,
    postCascadeImprovementDb: post.fullErrorImprovementDb,
    postAecErrorRms: post.aecErrorRms,
    postBaselineErrorRms: post.baselineErrorRms,
    postCandidateErrorRms: post.candidateErrorRms,
  }
}

export async function scoreScene(scene, row, protocol) {
  if (row.runtimeFailure) {
    return { id: scene.id, corpus: scene.corpus, condition: scene.condition, group: scene.group, pathClass: scene.pathClass,
      quiet: scene.quiet, runtimeFailure: row.runtimeFailure, files: row.files, metricsAvailable: false }
  }
  const input = await sourceWave(scene.input, scene.sourceHashes.input)
  const target = await sourceWave(scene.target, scene.sourceHashes.target)
  let echo = null
  if (scene.echo) {
    echo = await sourceWave(scene.echo, scene.sourceHashes.echo)
    scene._echoSamples = echo
  } else if (baseCondition(scene.condition) === 'echo-only') {
    echo = input
  }
  const aecName = `${scene.id}--aec.wav`, baselineName = `${scene.id}--baseline.wav`, candidateName = `${scene.id}--candidate.wav`
  const aec = await verifiedWave(resolve(OUT, 'audio', aecName), row.files[aecName])
  const baseline = await verifiedWave(resolve(OUT, 'audio', baselineName), row.files[baselineName])
  const candidate = await verifiedWave(resolve(OUT, 'audio', candidateName), row.files[candidateName])
  if ([aec, baseline, candidate].some(samples => samples.length !== input.length)) throw new Error(`Output length mismatch: ${scene.id}`)

  const active100ms = [], silent100ms = []
  const step = protocol.windows.shortWindowHopSeconds
  for (let start = 0; start + step <= scene.seconds + 1e-9; start += step) {
    const metric = windowMetric('100ms', start, start + step, input, target, echo, aec, baseline, candidate, protocol)
    if (metric.targetActive) active100ms.push(metric)
    if (metric.targetSilent) silent100ms.push(metric)
  }
  const whole = []
  for (const [label, range] of [
    ['full-recording', [0, scene.seconds]],
    ['whole-phrase', protocol.windows.nearSpeechWhole],
    ['late-speech', protocol.windows.lateSpeech],
  ]) {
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
  const disappearance = scene.group === 'disappears'
    ? disappearanceMetric(scene, row, input, target, aec, baseline, candidate, protocol) : null
  const smartnetRatio = row.baselineSmartnet?.inferenceP95Ms > 0
    ? row.candidateSmartnet.inferenceP95Ms / row.baselineSmartnet.inferenceP95Ms : null
  return {
    id: scene.id, corpus: scene.corpus, condition: scene.condition, group: scene.group, pathClass: scene.pathClass,
    quiet: scene.quiet, samples: scene.samples, seconds: scene.seconds, runtimeFailure: null, metricsAvailable: true,
    files: row.files,
    noEcho,
    doubleTalk,
    whole,
    active100ms,
    silent100ms,
    echoWindows,
    echoOnlyEligible: eligibleEchoOnly(scene),
    disappearance,
    worst100msImprovementDb: minimum(active100ms.map(metric => metric.fullErrorImprovementDb)),
    worstWholeImprovementDb: minimum(whole.map(metric => metric.fullErrorImprovementDb)),
    minimumProjectedVoiceGainDb: minimum([...active100ms, ...whole].map(metric => metric.candidateProjectedVoiceGainDb)),
    maxNoiseRmsGrowthDb: maximum(silent100ms.map(metric => metric.noiseRmsGrowthDb)),
    maxNoisePeakGrowthDb: maximum(silent100ms.map(metric => metric.noisePeakGrowthDb)),
    maxRawAecRmsGrowthDb: maximum(silent100ms.map(metric => metric.rawAecRmsGrowthDb)),
    maxRawAecPeakGrowthDb: maximum(silent100ms.map(metric => metric.rawAecPeakGrowthDb)),
    aecP95Ms: row.aec?.p95Ms ?? null,
    aecP99Ms: row.aec?.p99Ms ?? null,
    baselineSmartnetP95Ms: row.baselineSmartnet?.inferenceP95Ms ?? null,
    candidateSmartnetP95Ms: row.candidateSmartnet?.inferenceP95Ms ?? null,
    smartnetP95Ratio: smartnetRatio,
    aecStats: row.aec,
    baselineSmartnetStats: row.baselineSmartnet,
    candidateSmartnetStats: row.candidateSmartnet,
  }
}

function gate(id, label, passed, observed, threshold, failures = []) {
  return { id, label, passed: !!passed, observed, threshold, failureCount: failures.length, failures: failures.slice(0, 50) }
}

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
    gate('disappearance-lag', 'Disappearance: lagrelease <=0,5 с', disappears.length > 0 && !lagFailures.length,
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
    noEchoRawBitExact: scene.noEcho?.rawBitExact ?? null,
    noEchoFinalBitExact: scene.noEcho?.finalBitExact ?? null,
    doubleTalkImprovementDb: scene.doubleTalk?.fullErrorImprovementDb ?? null,
    worst100msImprovementDb: scene.worst100msImprovementDb ?? null,
    worstWholeImprovementDb: scene.worstWholeImprovementDb ?? null,
    minimumProjectedVoiceGainDb: scene.minimumProjectedVoiceGainDb ?? null,
    echoEarlyErleDb: scene.echoWindows?.[0]?.echoOnlyErleDb ?? null,
    echoLateErleDb: scene.echoWindows?.[1]?.echoOnlyErleDb ?? null,
    releaseLagSeconds: scene.disappearance?.releaseLagSeconds ?? null,
    postErleDb: scene.disappearance?.postErleDb ?? null,
    maxNoiseRmsGrowthDb: scene.maxNoiseRmsGrowthDb ?? null,
    maxNoisePeakGrowthDb: scene.maxNoisePeakGrowthDb ?? null,
    maxRawAecRmsGrowthDb: scene.maxRawAecRmsGrowthDb ?? null,
    maxRawAecPeakGrowthDb: scene.maxRawAecPeakGrowthDb ?? null,
    aecP95Ms: scene.aecP95Ms ?? null,
    aecP99Ms: scene.aecP99Ms ?? null,
    baselineSmartnetP95Ms: scene.baselineSmartnetP95Ms ?? null,
    candidateSmartnetP95Ms: scene.candidateSmartnetP95Ms ?? null,
    smartnetP95Ratio: scene.smartnetP95Ratio ?? null,
  }
}

async function buildReport(protocol, run, scenes, gates, summary) {
  const lines = [
    '# AEC shadow-v1 — offline go/no-go — 30.11.2026 resume', '',
    `**Решение: ${summary.decision}.** Production-тракт и веса не изменялись; commit/push не выполнялись.`, '',
    '## Замороженный протокол', '',
    `- SHA-256 протокола: \`${run.protocolSha256}\``,
    `- Кандидат: \`shared-selected-delay-return.ts\`, SHA-256 \`${protocol.candidate.sha256}\``,
    `- База: \`${protocol.baseline.model}\`, \`protect12-bounded-v1\`, \`pauseSuppression: true\``,
    `- SHA-256 модели: \`${protocol.baseline.modelSha256}\``,
    `- SHA-256 sidecar: \`${protocol.baseline.sidecarSha256}\``,
    `- Research-only FFT: \`aecFft.ts\`, SHA-256 \`${protocol.sources['client/scripts/voice-robustness/aecFft.ts']}\``,
    `- Fixed AEC/identity bridge: 480 samples / 10 ms; common prefix: 480 samples; total compensation: 960 samples; SmartNet synthesis alignment: 304 samples; tail: 1 s.`,
    '- Старая `v54-psa` не использовалась. Target читает только scorer, после inference.', '',
    '## Corpus', '',
    '| Манифест | Сцен |', '|---|---:|',
    ...protocol.corpora.map(corpus => `| ${corpus.name} | ${corpus.cases.length} |`),
    `| Всего | ${scenes.length} |`, '',
    `Условия: ${protocol.coverage.conditions.join(', ')}.`, '',
    '## Гейты', '', '| Проверка | Результат | Наблюдение | Порог | Сбоев |', '|---|---|---:|---:|---:|',
    ...gates.map(item => `| ${item.label} | ${item.passed ? 'PASS' : 'FAIL'} | ${item.observed ?? 'n/a'} | ${item.threshold} | ${item.failureCount} |`), '',
    '### Обязательные gates вне offline-области', '', '| Проверка | Статус | Причина |', '|---|---|---|',
    ...(protocol.mandatoryUnevaluatedGates ?? []).map(item => `| ${item.label} | NOT-EVALUATED | ${item.reason} |`), '',
    'Итоговый GO требует прохождения и offline-гейтов, и обязательных browser/runtime/reset/physical gates. Любой NOT-EVALUATED означает NO-GO для полного shadow-v1.', '',
    '## Ключевые группы', '',
    `- No-echo: ${summary.noEchoExact}/${summary.noEchoTotal} побитово точных AEC и final A/B.`,
    `- Direct double-talk: min/median ${summary.directDoubleTalkMinDb} / ${summary.directDoubleTalkMedianDb} дБ.`,
    `- Room double-talk: min/median ${summary.roomDoubleTalkMinDb} / ${summary.roomDoubleTalkMedianDb} дБ.`,
    `- Direct echo-only ERLE: min ${summary.directEchoErleMinDb} дБ; room: min ${summary.roomEchoErleMinDb} дБ.`,
    `- Disappearance lag: max ${summary.disappearanceLagMaxSeconds} с; post ERLE: min ${summary.disappearancePostErleMinDb} дБ.`,
    `- Target-silent 100 ms: max RMS growth ${summary.maxNoiseRmsGrowthDb} дБ; max peak growth ${summary.maxNoisePeakGrowthDb} дБ.`,
    `- AEC timing: worst scene p95 ${summary.aecWorstP95Ms} ms, p99 ${summary.aecWorstP99Ms} ms.`,
    `- SmartNet p95 ratio: max ${summary.smartnetP95RatioMax}.`, '',
    '## Наиболее существенные сбои', '',
  ]
  const failures = gates.filter(item => !item.passed).flatMap(item => item.failures.map(failure => ({ gate: item.id, ...failure })))
  if (!failures.length) lines.push('Нет численных сбоев.')
  else for (const failure of failures.slice(0, 30)) lines.push(`- ${failure.gate}: ${JSON.stringify(failure)}`)
  lines.push('', '## Пробелы покрытия', '')
  for (const missing of protocol.coverage.missing) lines.push(`- ${missing}.`)
  lines.push('', 'Speech-free colored-noise/fan/soft+strong-click контроли содержат эхо или нелинейное эхо. Они не выдаются за чистый noise-only без эха. No-echo normal/quiet сцены содержат цифровые нули в паузах; отдельной standalone-silence сцены нет.', '',
    '## Границы', '',
    '- Это офлайн-повтор текущей neural-стадии SmartNet с завершённым pause envelope, а не полный звонок.',
    '- Нет реального AudioWorklet/Worker scheduling, браузерного deadline, codec/RTP, физического микрофона, native capture AEC, внешнего звонка или device-профилей.',
    '- `pauseSuppression:true` воспроизведён через текущий `SmartNetPauseProtection`, auxiliary speech head и существующий Silero VAD; deep profile выключен, как в production по умолчанию.',
    '- Timing измерен в Node на этом ПК и не сертифицирует realtime budget на устройствах.',
    '- Полный numeric pass не был бы automatic rollout; физическое/браузерное независимое тестирование осталось бы обязательным.', '',
    '## Артефакты', '',
    '- `protocol.json`, `protocol.sha256`, `frozen-sources.json`',
    '- `run.json`, `progress.json`, `audio/*.wav`',
    '- `per-scene-metrics.json`, `per-scene-metrics.csv`',
    '- `gate-results.json`, `summary.json`, `report.md`, `artifact-hashes.json`', '')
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
  const direct = valid.filter(scene => scene.group === 'direct')
  const room = valid.filter(scene => scene.group === 'room')
  const disappears = valid.filter(scene => scene.group === 'disappears')
  const noEcho = valid.filter(scene => scene.group === 'no-echo')
  const echo = valid.filter(scene => scene.echoOnlyEligible).flatMap(scene => scene.echoWindows.map(metric => ({ ...metric, pathClass: scene.pathClass })))
  const unitTests = await loadJson(resolve(OUT, 'unit-tests.json')).catch(() => null)
  const numericPassed = gates.every(item => item.passed)
  const unevaluatedGates = (protocol.mandatoryUnevaluatedGates ?? []).map(item => ({ ...item, status: 'NOT-EVALUATED', passed: false }))
  const allPassed = numericPassed && unevaluatedGates.length === 0
  const summary = {
    schema: 'aec-shadow-v1-summary-v1',
    experiment: protocol.experiment,
    protocolSha256: protocolHash,
    runSha256: sha(await readFile(resolve(OUT, 'run.json'))),
    decision: allPassed ? 'GO' : 'NO-GO',
    numericDecision: numericPassed ? 'GO' : 'NO-GO',
    allPredeclaredOfflineGatesPassed: numericPassed,
    allPredeclaredGatesPassed: allPassed,
    unevaluatedMandatoryGates: unevaluatedGates,
    productionModified: false,
    modelWeightsModified: false,
    finalHoldoutUsed: false,
    promotionEligible: false,
    sceneCount: scenes.length,
    runtimeFailures: run.failures.length,
    noEchoTotal: noEcho.length,
    noEchoExact: noEcho.filter(scene => scene.noEcho?.rawBitExact && scene.noEcho?.finalBitExact).length,
    directDoubleTalkMinDb: round(minimum(direct.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    directDoubleTalkMedianDb: round(median(direct.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    roomDoubleTalkMinDb: round(minimum(room.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    roomDoubleTalkMedianDb: round(median(room.map(scene => scene.doubleTalk.fullErrorImprovementDb))),
    directEchoErleMinDb: round(minimum(echo.filter(metric => metric.pathClass === 'direct').map(metric => metric.echoOnlyErleDb))),
    roomEchoErleMinDb: round(minimum(echo.filter(metric => metric.pathClass === 'room').map(metric => metric.echoOnlyErleDb))),
    disappearanceLagMaxSeconds: round(maximum(disappears.map(scene => scene.disappearance?.releaseLagSeconds))),
    disappearancePostErleMinDb: round(minimum(disappears.map(scene => scene.disappearance?.postErleDb))),
    maxNoiseRmsGrowthDb: round(maximum(valid.flatMap(scene => scene.silent100ms.map(metric => metric.noiseRmsGrowthDb)))),
    maxNoisePeakGrowthDb: round(maximum(valid.flatMap(scene => scene.silent100ms.map(metric => metric.noisePeakGrowthDb)))),
    aecWorstP95Ms: round(maximum(valid.map(scene => scene.aecP95Ms))),
    aecWorstP99Ms: round(maximum(valid.map(scene => scene.aecP99Ms))),
    smartnetP95RatioMax: round(maximum(valid.map(scene => scene.smartnetP95Ratio))),
    unitTests,
    missingCoverage: protocol.coverage.missing,
    boundary: run.boundary,
  }
  const rows = scenes.map(csvRow)
  const columns = Object.keys(rows[0] ?? {})
  const csv = [columns.join(','), ...rows.map(row => columns.map(column => csvValue(row[column])).join(','))].join('\n') + '\n'
  const report = await buildReport(protocol, run, scenes, gates, summary)
  await writeFile(resolve(OUT, 'per-scene-metrics.json'), json({ protocolSha256: protocolHash, runSha256: summary.runSha256, scenes }))
  await writeFile(resolve(OUT, 'per-scene-metrics.csv'), csv)
  await writeFile(resolve(OUT, 'gate-results.json'), json({ protocolSha256: protocolHash, gates, unevaluatedGates, numericPassed, allPassed }))
  await writeFile(resolve(OUT, 'summary.json'), json(summary))
  await writeFile(resolve(OUT, 'report.md'), report)
  const artifactNames = ['protocol.json', 'protocol.sha256', 'frozen-sources.json', 'run.json', 'per-scene-metrics.json', 'per-scene-metrics.csv', 'gate-results.json', 'summary.json', 'report.md']
  const artifacts = {}
  for (const name of artifactNames) artifacts[name] = sha(await readFile(resolve(OUT, name)))
  await writeFile(resolve(OUT, 'artifact-hashes.json'), json(artifacts))
  console.log(json({ decision: summary.decision, scenes: scenes.length, gates: gates.map(item => ({ id: item.id, passed: item.passed, observed: item.observed, failureCount: item.failureCount })) }))
  if (!allPassed) process.exitCode = 2
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  scoreAll().catch(error => { console.error(error); process.exitCode = 1 })
}

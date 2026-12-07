import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWrite, digest } from '../checkpoint.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const output = resolve(repo, 'output/aec-browser-shadow-v1-20261130-resume')
const args = process.argv.slice(2)
function argument(name, fallback) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const captures = resolve(repo, argument('--captures', join(output, 'full')))
const frozen = JSON.parse(await readFile(join(output, 'frozen-inputs.json'), 'utf8'))
const gates = frozen.gates
const manifest = JSON.parse(await readFile(join(output, 'fixture-manifest.json'), 'utf8'))
await validateFrozen(frozen)
const selected = argument('--scenes', '')
const sceneIds = selected ? new Set(selected.split(',')) : null
const scenes = manifest.scenes.filter(scene => !sceneIds || sceneIds.has(scene.id))
const records = []
const missing = []
for (const scene of scenes) {
  const metadataPath = join(captures, `${scene.id}.metadata.json`)
  if (!await access(metadataPath).then(() => true, () => false)) { missing.push(scene.id); continue }
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  if (metadata.provenanceSha256 !== digest(await readFile(join(output, 'frozen-inputs.json')))) throw new Error(`Provenance mismatch: ${scene.id}`)
  const capturePath = join(captures, `${scene.id}.capture.f32`)
  const capture = await access(capturePath).then(() => true, () => false) ? readCapture(await readFile(capturePath)) : null
  const snapshotPath = join(captures, `${scene.id}.snapshots.f32`)
  const snapshots = await access(snapshotPath).then(() => true, () => false) ? readSnapshots(await readFile(snapshotPath)) : []
  const cleanupPath = join(captures, `${scene.id}.cleanup.json`)
  const cleanup = await access(cleanupPath).then(() => true, () => false) ? JSON.parse(await readFile(cleanupPath, 'utf8')) : null
  records.push({ scene, metadata, capture, snapshots, cleanup })
}
const byId = new Map(records.map(record => [record.scene.id, record]))
const channel = { decodedReference: 0, referencePostGain: 1, sentReference: 2, microphone: 3, echoOnly: 4, near: 5, aec: 6, drySmart: 7, chainSmart: 8 }
const gateResults = []
function gate(name, passed, details, verified = true) {
  gateResults.push({ name, status: !verified ? 'unverified' : passed ? 'pass' : 'fail', details })
}

function requireRecord(id) {
  const record = byId.get(id)
  if (!record?.capture) throw new Error(`Missing raw capture: ${id}`)
  return record
}

function sourceOffset(metadata) { return metadata.sourceStartFrame - metadata.captureStartFrame }
function delayOf(metadata, branch) {
  const value = metadata[branch]?.stats?.playbackDelaySamples
  if (!Number.isInteger(value) || value <= 0) throw new Error(`Missing SmartNet delay: ${branch}`)
  return value
}
function alignedSource(record, outputChannel, branch, startSeconds, endSeconds, extraDelay = 0) {
  const { metadata, capture } = record
  const offset = sourceOffset(metadata)
  const start = offset + Math.round(startSeconds * 48000) + delayOf(metadata, branch) + extraDelay
  const length = Math.round((endSeconds - startSeconds) * 48000)
  if (start < 0 || start + length > capture[0].length) throw new Error(`Aligned range outside capture: ${record.scene.id}`)
  return capture[outputChannel].subarray(start, start + length)
}
function sourceRange(record, inputChannel, startSeconds, endSeconds) {
  const start = sourceOffset(record.metadata) + Math.round(startSeconds * 48000)
  const length = Math.round((endSeconds - startSeconds) * 48000)
  return record.capture[inputChannel].subarray(start, start + length)
}
function rms(samples) {
  let sum = 0
  for (const value of samples) sum += value * value
  return Math.sqrt(sum / Math.max(1, samples.length))
}
function peak(samples) {
  let maximum = 0
  for (const value of samples) maximum = Math.max(maximum, Math.abs(value))
  return maximum
}
function db(value) { return 20 * Math.log10(Math.max(value, 1e-15)) }
function ratioDb(numerator, denominator) { return db(numerator) - db(denominator) }
function percentile(values, fraction) {
  if (!values.length) return null
  const sorted = Float64Array.from(values).sort()
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]
}
function median(values) { return percentile(values, 0.5) }
function exactComparison(a, b) {
  const length = Math.min(a.length, b.length)
  const aBits = new Uint32Array(a.buffer, a.byteOffset, a.length)
  const bBits = new Uint32Array(b.buffer, b.byteOffset, b.length)
  let bitMismatches = 0
  let numericMismatches = 0
  let maxAbsoluteDifference = 0
  let firstMismatch = -1
  for (let i = 0; i < length; i++) {
    if (aBits[i] !== bBits[i]) {
      bitMismatches++
      if (firstMismatch < 0) firstMismatch = i
    }
    if (a[i] !== b[i]) numericMismatches++
    maxAbsoluteDifference = Math.max(maxAbsoluteDifference, Math.abs(a[i] - b[i]))
  }
  return { samples: length, bitMismatches, numericMismatches, maxAbsoluteDifference, firstMismatch, exact: length === a.length && length === b.length && bitMismatches === 0 }
}
function findExactLag(reference, delayed, center = 480, radius = 128, samples = 48000) {
  let best = null
  for (let lag = center - radius; lag <= center + radius; lag++) {
    let error = 0
    for (let i = 0; i < samples; i++) {
      const difference = reference[i] - delayed[i + lag]
      error += difference * difference
    }
    if (!best || error < best.error || (error === best.error && Math.abs(lag - center) < Math.abs(best.lag - center))) best = { lag, error }
  }
  return { lagSamples: best.lag, lagMs: best.lag / 48, squaredError: best.error }
}
function fullError(output, target) {
  let dryEnergy = 0
  let chainEnergy = 0
  let cross = 0
  let targetEnergy = 0
  for (let i = 0; i < target.length; i++) {
    const dryError = output.dry[i] - target[i]
    const chainError = output.chain[i] - target[i]
    dryEnergy += dryError * dryError
    chainEnergy += chainError * chainError
    cross += output.chain[i] * target[i]
    targetEnergy += target[i] * target[i]
  }
  const projection = cross / Math.max(targetEnergy, 1e-30)
  return {
    samples: target.length,
    dryErrorRms: Math.sqrt(dryEnergy / target.length),
    chainErrorRms: Math.sqrt(chainEnergy / target.length),
    fullErrorImprovementDb: ratioDb(Math.sqrt(dryEnergy / target.length), Math.sqrt(chainEnergy / target.length)),
    projectedVoiceGain: projection,
    projectedVoiceGainDb: db(projection),
    targetRms: rms(target),
  }
}
function compareBranches(record, startSeconds, endSeconds) {
  const target = sourceRange(record, channel.near, startSeconds, endSeconds)
  const dry = alignedSource(record, channel.drySmart, 'dry', startSeconds, endSeconds)
  const chain = alignedSource(record, channel.chainSmart, 'chain', startSeconds, endSeconds, 480)
  return fullError({ dry, chain }, target)
}
function noEchoRecord(record) {
  const start = 4
  const end = record.scene.durationSeconds - 1
  const offset = sourceOffset(record.metadata)
  const mic = record.capture[channel.microphone].subarray(offset, offset + record.scene.durationSeconds * 48000)
  const aec = record.capture[channel.aec].subarray(offset + 480, offset + 480 + record.scene.durationSeconds * 48000)
  const lag = findExactLag(mic, record.capture[channel.aec], 480, 128, Math.min(48000, mic.length - 1024))
  const dry = alignedSource(record, channel.drySmart, 'dry', start, end)
  const chain = alignedSource(record, channel.chainSmart, 'chain', start, end, 480)
  return {
    bridgeLag: lag,
    aecVsDry: exactComparison(aec, mic),
    smartnetAB: exactComparison(chain, dry),
    referencePrePost: exactComparison(record.capture[channel.decodedReference], record.capture[channel.referencePostGain]),
    quality: compareBranches(record, start, end),
  }
}
function echoOnlyErle(record) {
  const offset = sourceOffset(record.metadata)
  const windows = []
  for (const [start, end] of gates.hardGates.echoOnly.pauseWindowsSeconds) {
    const mic = record.capture[channel.microphone].subarray(offset + start * 48000, offset + end * 48000)
    const residual = record.capture[channel.aec].subarray(offset + 480 + start * 48000, offset + 480 + end * 48000)
    windows.push({ startSeconds: start, endSeconds: end, microphoneRms: rms(mic), residualRms: rms(residual), erleDb: ratioDb(rms(mic), rms(residual)) })
  }
  return windows
}
function disappearance(record) {
  const offset = sourceOffset(record.metadata)
  const windows = []
  for (let start = 6; start < 15; start += 0.1) {
    const from = offset + Math.round(start * 48000)
    const to = from + 4800
    const residual = record.capture[channel.aec].subarray(from + 480, to + 480)
    windows.push({ startSeconds: Number(start.toFixed(1)), rms: rms(residual), peak: peak(residual) })
  }
  const before = windows.filter(window => window.startSeconds >= 6 && window.startSeconds < 8).map(window => window.rms)
  const pre = median(before)
  const threshold = pre * 0.1
  let releaseLag = null
  for (let i = 0; i < windows.length; i++) {
    if (windows[i].startSeconds < 8) continue
    if (windows.slice(i, i + 3).every(window => window.rms <= threshold)) { releaseLag = windows[i].startSeconds - 8; break }
  }
  const post = windows.filter(window => window.startSeconds >= 9).map(window => ratioDb(pre, window.rms))
  let maxGrowthDb = -Infinity
  for (let i = 1; i < windows.length; i++) {
    const previous = windows[i - 1]
    const current = windows[i]
    if (current.startSeconds < 8 || previous.rms < 1e-7 || current.rms < 1e-7) continue
    maxGrowthDb = Math.max(maxGrowthDb, ratioDb(current.rms, previous.rms))
  }
  return { preEchoRms: pre, releaseLagSeconds: releaseLag, postErleDb: median(post), maxWindowGrowthDb: Number.isFinite(maxGrowthDb) ? maxGrowthDb : 0, windows }
}
function noiseGrowth(record) {
  const offset = sourceOffset(record.metadata)
  let maxRmsGrowthDb = -Infinity
  let maxPeakGrowthDb = -Infinity
  let worstRmsWindow = null
  let worstPeakWindow = null
  const windows = []
  for (let start = 1; start < record.scene.durationSeconds - 0.2; start += 0.1) {
    const from = offset + Math.round(start * 48000)
    const to = from + 4800
    const mic = record.capture[channel.microphone].subarray(from, to)
    const processed = record.capture[channel.aec].subarray(from + 480, to + 480)
    if (rms(mic) < 1e-8) continue
    const rmsGrowth = ratioDb(rms(processed), rms(mic))
    const peakGrowth = ratioDb(peak(processed), peak(mic))
    if (rmsGrowth > maxRmsGrowthDb) { maxRmsGrowthDb = rmsGrowth; worstRmsWindow = start }
    if (peakGrowth > maxPeakGrowthDb) { maxPeakGrowthDb = peakGrowth; worstPeakWindow = start }
    windows.push({ startSeconds: Number(start.toFixed(1)), rmsGrowthDb: rmsGrowth, peakGrowthDb: peakGrowth })
  }
  return { maxRmsGrowthDb, maxPeakGrowthDb, worstRmsWindow, worstPeakWindow, windows }
}
function resetStale(record) {
  const resetAt = record.scene.resetAtSeconds
  const start = resetAt + 2
  const end = record.scene.durationSeconds - 1
  const offset = sourceOffset(record.metadata)
  const mic = record.capture[channel.microphone].subarray(offset + start * 48000, offset + end * 48000)
  const aec = record.capture[channel.aec].subarray(offset + 480 + start * 48000, offset + 480 + end * 48000)
  const dry = alignedSource(record, channel.drySmart, 'dry', start, end)
  const chain = alignedSource(record, channel.chainSmart, 'chain', start, end, 480)
  return { startSeconds: start, endSeconds: end, aecVsDry: exactComparison(aec, mic), smartnetAB: exactComparison(chain, dry), staleEchoSamples: exactComparison(aec, mic).bitMismatches }
}
function maxCounter(history, key) {
  return Math.max(0, ...history.map(value => Number.isFinite(value[key]) ? value[key] : 0))
}
function clockMetrics(record) {
  const points = record.metadata.clockSamples.filter(point => point.contextTime > 5 && point.contextTime < record.scene.durationSeconds - 5)
  if (points.length < 10) return { verified: false, samples: points.length }
  const first = points[0]
  const last = points.at(-1)
  const elapsed = last.wallMs - first.wallMs
  const driftSamples = (last.audioFrame - first.audioFrame) - elapsed * 48
  const meanX = points.reduce((sum, point) => sum + point.wallMs, 0) / points.length
  const meanY = points.reduce((sum, point) => sum + point.audioFrame, 0) / points.length
  let numerator = 0
  let denominator = 0
  for (const point of points) {
    numerator += (point.wallMs - meanX) * (point.audioFrame - meanY)
    denominator += (point.wallMs - meanX) ** 2
  }
  const slope = numerator / denominator
  return { verified: true, samples: points.length, elapsedSeconds: elapsed / 1000, driftSamples, slopeSamplesPerMs: slope, driftPpm: (slope / 48 - 1) * 1e6 }
}
function correlationLag(sent, decoded) {
  const n = sent.length
  const limit = Math.floor(0.5 * 48000)
  const stride = 8
  function scoreAt(lag, step) {
    const from = Math.max(0, lag)
    const to = Math.min(n, n + lag)
    let cross = 0
    let sentEnergy = 0
    let decodedEnergy = 0
    for (let t = from; t < to; t += step) {
      const a = sent[t - lag]
      const b = decoded[t]
      cross += a * b
      sentEnergy += a * a
      decodedEnergy += b * b
    }
    return cross / Math.max(Math.sqrt(sentEnergy * decodedEnergy), 1e-30)
  }
  let coarse = null
  for (let lag = -limit; lag <= limit; lag += stride) {
    const score = scoreAt(lag, stride)
    if (!coarse || score > coarse.score) coarse = { lag, score }
  }
  let best = null
  for (let lag = coarse.lag - stride * 2; lag <= coarse.lag + stride * 2; lag++) {
    const score = scoreAt(lag, 1)
    if (!best || score > best.score) best = { lagSamples: lag, lagMs: lag / 48, correlation: score }
  }
  return best
}
function snapshotMetrics(record) {
  return record.snapshots.map(snapshot => {
    const sourceSeconds = (snapshot.startFrame + 24000 - sourceOffset(record.metadata)) / 48000
    return { sourceSeconds, ...correlationLag(snapshot.channels[channel.sentReference], snapshot.channels[channel.decodedReference]) }
  })
}

const noEcho = {}
for (const id of gates.hardGates.noEchoExact.scenes) {
  if (byId.has(id)) noEcho[id] = noEchoRecord(requireRecord(id))
}
const referenceExact = Object.values(noEcho).every(value => value.referencePrePost.exact)
gate('identity/frozen-current-model', frozen.model.sha256 === frozen.model.sidecar.sha256 && frozen.model.path.endsWith('smartnet-v54-clicks-v1.onnx') && frozen.candidate.sha256 === gates.identity.candidateExpectedSha256, { modelSha256: frozen.model.sha256, candidateSha256: frozen.candidate.sha256, aecFftSha256: frozen.sources['client/scripts/voice-robustness/aecFft.ts'] })
const wiringRecords = records.filter(record => record.metadata.wiring)
const wiringFailures = []
for (const record of wiringRecords) {
  const value = record.metadata.wiring
  if (value.remoteAudioTracks !== 1 || value.remoteVideoTracks !== 0 || value.peerAOutboundAudioTracks !== 1 || value.peerAOutboundVideoTracks !== 0 || value.peerBOutboundTracks !== 0 || value.htmlAudioVolume !== 1 || value.htmlAudioMuted || value.htmlAudioPaused || value.deafened || value.feedbackDucked || value.screenAudio || value.selfDownlink || value.getUserMediaCalls !== 0 || value.aecOutputConnectedToPeerOrDestination || !value.referenceTapBeforeAnalyserAndGain || value.referenceGain !== 1 || value.microphoneMixGain !== 1) wiringFailures.push(record.scene.id)
}
gate('wiring/one-decoded-remote-track-recorder-only', wiringRecords.length === records.length && wiringFailures.length === 0, { scenes: wiringRecords.length, failures: wiringFailures })
gate('wiring/reference-post-gain-bit-exact', referenceExact, Object.fromEntries(Object.entries(noEcho).map(([id, value]) => [id, value.referencePrePost])))
const exactFailures = Object.entries(noEcho).filter(([, value]) => value.bridgeLag.lagSamples !== 480 || !value.aecVsDry.exact || !value.smartnetAB.exact).map(([id]) => id)
gate('no-echo/exact-480-sample-controls', Object.keys(noEcho).length === gates.hardGates.noEchoExact.scenes.length && exactFailures.length === 0, { scenes: noEcho, failures: exactFailures })

const nearSpeech = ['no-echo-normal', 'no-echo-quiet'].filter(id => byId.has(id)).map(id => ({ id, ...compareBranches(requireRecord(id), 4, requireRecord(id).scene.durationSeconds - 1) }))
const nearFailures = nearSpeech.filter(value => value.fullErrorImprovementDb < -gates.hardGates.nearSpeech.maxFullErrorRegressionDb || value.projectedVoiceGainDb < gates.hardGates.nearSpeech.minProjectedVoiceGainDb)
gate('quality/near-speech', nearSpeech.length === 2 && nearFailures.length === 0, { scenes: nearSpeech, failures: nearFailures.map(value => value.id) })
const doubleTalk = ['double-talk-direct', 'double-talk-room'].filter(id => byId.has(id)).map(id => ({ id, ...compareBranches(requireRecord(id), 4, requireRecord(id).scene.durationSeconds - 1) }))
const doubleFailures = doubleTalk.filter(value => {
  const minimum = value.id.endsWith('direct') ? gates.hardGates.doubleTalk.minDirectFullErrorImprovementDb : gates.hardGates.doubleTalk.minRoomFullErrorImprovementDb
  return value.fullErrorImprovementDb < minimum || value.projectedVoiceGainDb < gates.hardGates.doubleTalk.minProjectedVoiceGainDb
})
gate('quality/double-talk', doubleTalk.length === 2 && doubleFailures.length === 0, { scenes: doubleTalk, failures: doubleFailures.map(value => value.id) })
const echoOnly = ['echo-only-direct', 'echo-only-room'].filter(id => byId.has(id)).map(id => ({ id, windows: echoOnlyErle(requireRecord(id)) }))
const echoFailures = echoOnly.filter(value => value.windows.some(window => window.erleDb < (value.id.endsWith('direct') ? gates.hardGates.echoOnly.minDirectErleDb : gates.hardGates.echoOnly.minRoomErleDb)))
gate('quality/echo-only-erle', echoOnly.length === 2 && echoFailures.length === 0, { scenes: echoOnly, failures: echoFailures.map(value => value.id) })
const disappearanceResult = byId.has('echo-disappears') ? disappearance(requireRecord('echo-disappears')) : null
gate('quality/echo-disappearance', !!disappearanceResult && disappearanceResult.releaseLagSeconds !== null && disappearanceResult.releaseLagSeconds <= gates.hardGates.disappearance.maxReleaseLagSeconds && disappearanceResult.postErleDb >= gates.hardGates.disappearance.minPostErleDb && disappearanceResult.maxWindowGrowthDb <= gates.hardGates.disappearance.maxWindowGrowthDb, disappearanceResult)
const noiseIds = ['noise-colored', 'noise-fan', 'noise-clicks-soft', 'noise-clicks-strong', 'noise-nonlinear']
const noise = noiseIds.filter(id => byId.has(id)).map(id => ({ id, ...noiseGrowth(requireRecord(id)) }))
const noiseFailures = noise.filter(value => value.maxRmsGrowthDb > gates.hardGates.noiseOnly.maxRmsGrowthDb || value.maxPeakGrowthDb > gates.hardGates.noiseOnly.maxPeakGrowthDb)
gate('quality/noise-only-growth', noise.length === noiseIds.length && noiseFailures.length === 0, { scenes: noise, failures: noiseFailures.map(value => value.id) })

const allTimings = records.flatMap(record => record.metadata.aec?.stats?.timings ?? [])
const aecP95 = percentile(allTimings, 0.95)
const aecP99 = percentile(allTimings, 0.99)
const aecMax = Math.max(0, ...allTimings)
const aecLate = records.reduce((sum, record) => sum + (record.metadata.aec?.stats?.lateBlocks ?? 0), 0)
const aecBypass = records.reduce((sum, record) => sum + (record.metadata.aec?.stats?.bypassSamples ?? 0), 0)
const aecFailures = records.reduce((sum, record) => sum + (record.metadata.aec?.stats?.failureCount ?? 0) + (record.metadata.aec?.failures?.length ?? 0), 0)
const smartNetRuntime = records.map(record => {
  const dryP95 = median(record.metadata.dry.history.map(value => value.inferenceP95).filter(Number.isFinite))
  const chainP95 = median(record.metadata.chain.history.map(value => value.inferenceP95).filter(Number.isFinite))
  const dryP99 = Math.max(0, ...record.metadata.dry.history.map(value => value.inferenceP99 ?? 0))
  const chainP99 = Math.max(0, ...record.metadata.chain.history.map(value => value.inferenceP99 ?? 0))
  return {
    id: record.scene.id,
    dryP95Ms: dryP95,
    chainP95Ms: chainP95,
    p95Ratio: chainP95 / dryP95,
    dryMaxReportedP99Ms: dryP99,
    chainMaxReportedP99Ms: chainP99,
    dry: Object.fromEntries(['underruns', 'underrunSamples', 'lateBlocks', 'bypassSamples'].map(key => [key, maxCounter(record.metadata.dry.history, key)])),
    chain: Object.fromEntries(['underruns', 'underrunSamples', 'lateBlocks', 'bypassSamples'].map(key => [key, maxCounter(record.metadata.chain.history, key)])),
    failures: record.metadata.dry.failures.length + record.metadata.chain.failures.length,
  }
})
const runtimeTotals = {
  underruns: smartNetRuntime.reduce((sum, value) => sum + value.dry.underruns + value.chain.underruns, 0),
  underrunSamples: smartNetRuntime.reduce((sum, value) => sum + value.dry.underrunSamples + value.chain.underrunSamples, 0),
  lateBlocks: smartNetRuntime.reduce((sum, value) => sum + value.dry.lateBlocks + value.chain.lateBlocks, 0),
  bypassSamples: smartNetRuntime.reduce((sum, value) => sum + value.dry.bypassSamples + value.chain.bypassSamples, 0),
  failures: smartNetRuntime.reduce((sum, value) => sum + value.failures, 0) + aecFailures,
  aecLateBlocks: aecLate,
  aecBypassSamples: aecBypass,
}
const maxP95Ratio = Math.max(0, ...smartNetRuntime.map(value => Number.isFinite(value.p95Ratio) ? value.p95Ratio : Infinity))
gate('cpu/aec-p95-p99', aecP95 !== null && aecP95 <= gates.hardGates.cpuRuntime.aecMaxP95Ms && aecP99 <= gates.hardGates.cpuRuntime.aecMaxP99Ms, { p95Ms: aecP95, p99Ms: aecP99, maxMs: aecMax, blocks: allTimings.length })
gate('cpu/smartnet-p95-not-worse', maxP95Ratio <= gates.hardGates.cpuRuntime.smartNetCandidateP95MaxRatioToBaseline, { maxRatio: maxP95Ratio, scenes: smartNetRuntime })
gate('runtime/zero-underrun-late-bypass-failure', runtimeTotals.underruns === 0 && runtimeTotals.underrunSamples === 0 && runtimeTotals.lateBlocks === 0 && runtimeTotals.bypassSamples === 0 && runtimeTotals.aecLateBlocks === 0 && runtimeTotals.aecBypassSamples === 0 && runtimeTotals.failures === 0, runtimeTotals)

const latency = records.map(record => ({ id: record.scene.id, bridgeDeclaredSamples: record.metadata.bridgeDelaySamples, dryPlaybackDelaySamples: delayOf(record.metadata, 'dry'), chainPlaybackDelaySamples: delayOf(record.metadata, 'chain'), addedPlaybackDelaySamples: delayOf(record.metadata, 'chain') - delayOf(record.metadata, 'dry'), candidateBudgetSamples: delayOf(record.metadata, 'chain') + 480 }))
const measuredAddedDelays = Object.fromEntries(Object.entries(noEcho).map(([id, value]) => [id, value.bridgeLag.lagSamples]))
const latencyFailures = latency.filter(value => value.bridgeDeclaredSamples !== 480 || value.addedPlaybackDelaySamples !== 0 || value.candidateBudgetSamples > gates.hardGates.latency.maxCandidateBudgetSamples || Object.values(measuredAddedDelays).some(delay => delay !== 480))
gate('latency/fixed-480-and-budget', latencyFailures.length === 0, { scenes: latency, measuredAddedContentDelaySamples: measuredAddedDelays, failures: latencyFailures.map(value => value.id) })

const soak = byId.get('soak-10m')
const soakClock = soak ? clockMetrics(soak) : { verified: false }
const soakLags = soak ? snapshotMetrics(soak) : []
const lagDrift = soakLags.length >= 2 ? soakLags.at(-1).lagSamples - soakLags[0].lagSamples : null
const lagRange = soakLags.length >= 2 ? Math.max(...soakLags.map(value => value.lagSamples)) - Math.min(...soakLags.map(value => value.lagSamples)) : null
const tenMinute = !!soak && soak.scene.durationSeconds >= 600 && soak.metadata.capturedFrames >= 600 * 48000
gate('clock/ten-minute-audio-clock', tenMinute && soakClock.verified && Math.abs(soakClock.driftSamples) <= gates.hardGates.clock.maxAudioClockDriftSamples, { verified: tenMinute, ...soakClock }, tenMinute)
gate('clock/decoded-reference-lag-drift', tenMinute && lagDrift !== null && Math.abs(lagDrift) <= gates.hardGates.clock.maxDecodedReferenceLagDriftSamples, { verified: tenMinute, endpointDriftSamples: lagDrift, rangeSamples: lagRange, snapshots: soakLags }, tenMinute)

const resetResult = byId.has('reset-stale') ? resetStale(requireRecord('reset-stale')) : null
const cleanupFailures = records.filter(record => !record.cleanup || !record.cleanup.contextClosed || record.cleanup.postDisposeMessages !== 0).map(record => record.scene.id)
const lifecycleCycles = records.length
const resetCycles = records.reduce((sum, record) => sum + (record.metadata.aec?.stats?.resetCount ?? 0) + (record.metadata.resetEvents?.length ?? 0), 0)
gate('reset-dispose/stale-echo-and-fresh-instance', !!resetResult && resetResult.staleEchoSamples === 0 && resetResult.aecVsDry.exact && resetResult.smartnetAB.exact && noEcho['dispose-recreate']?.aecVsDry.exact && noEcho['dispose-recreate']?.smartnetAB.exact && cleanupFailures.length === 0, { reset: resetResult, freshInstance: noEcho['dispose-recreate'], cleanupFailures })
gate('reset-dispose/100-lifecycle-cycles', lifecycleCycles >= gates.hardGates.resetDispose.requiredLifecycleCycles && resetCycles >= gates.hardGates.resetDispose.requiredLifecycleCycles, { remoteAddRemoveAndDisposeCycles: lifecycleCycles, resetCycles, required: gates.hardGates.resetDispose.requiredLifecycleCycles }, lifecycleCycles >= gates.hardGates.resetDispose.requiredLifecycleCycles && resetCycles >= gates.hardGates.resetDispose.requiredLifecycleCycles)
gate('physical-listening/out-of-scope', false, gates.hardGates.physicalListening, false)

const failed = gateResults.filter(value => value.status === 'fail').map(value => value.name)
const unverified = gateResults.filter(value => value.status === 'unverified').map(value => value.name)
const browserDecision = failed.length || unverified.length ? 'NO-GO' : 'GO-BROWSER-RESEARCH-ONLY'
const artifacts = {}
for (const file of await readdir(captures)) {
  if (!/\.(?:f32|json|log)$/.test(file)) continue
  const path = join(captures, file)
  artifacts[relative(repo, path).replaceAll('\\', '/')] = digest(await readFile(path))
}
const score = {
  id: frozen.id,
  scoredAtUtc: new Date().toISOString(),
  captures,
  complete: missing.length === 0 && records.length === scenes.length,
  missingScenes: missing,
  frozenInputsSha256: digest(await readFile(join(output, 'frozen-inputs.json'))),
  scorerSha256: digest(await readFile(fileURLToPath(import.meta.url))),
  browserDecision,
  productionDecision: 'NO-GO',
  decisionReason: 'Research-only browser evidence. Any failed/unverified hard gate is NO-GO; physical/listening and production rollout are not authorized.',
  failedGates: failed,
  unverifiedGates: unverified,
  gates: gateResults,
  metrics: { noEcho, nearSpeech, doubleTalk, echoOnly, disappearance: disappearanceResult, noise, aec: { p95Ms: aecP95, p99Ms: aecP99, maxMs: aecMax, blocks: allTimings.length }, smartNetRuntime, runtimeTotals, latency, soakClock, soakReferenceLags: soakLags, referenceLagEndpointDriftSamples: lagDrift, referenceLagRangeSamples: lagRange, reset: resetResult, lifecycleCycles, resetCycles },
  artifacts,
}
await atomicWrite(join(captures, 'score.json'), JSON.stringify(score, null, 2))
await atomicWrite(join(captures, 'report.md'), renderReport(score))
console.log(JSON.stringify({ browserDecision, productionDecision: score.productionDecision, failedGates: failed, unverifiedGates: unverified, score: join(captures, 'score.json') }, null, 2))
if (!score.complete || failed.length || unverified.length) process.exitCode = 1

function renderReport(value) {
  const lines = [
    '# AEC browser shadow v1 — 30.11.2026 resume', '',
    `Решение: **${value.browserDecision}**; production: **${value.productionDecision}**.`, '',
    `Сцен: ${value.metrics.latency.length}; missing: ${value.missingScenes.join(', ') || 'нет'}.`, '',
    '| Gate | Статус |', '|---|---|',
    ...value.gates.map(gate => `| ${gate.name} | ${gate.status} |`), '',
    '## Ключевые метрики', '',
    `- AEC block p95/p99/max: ${value.metrics.aec.p95Ms?.toFixed(4) ?? 'n/a'} / ${value.metrics.aec.p99Ms?.toFixed(4) ?? 'n/a'} / ${value.metrics.aec.maxMs?.toFixed(4) ?? 'n/a'} ms.`,
    `- Runtime totals: ${JSON.stringify(value.metrics.runtimeTotals)}.`,
    `- Added SmartNet playout: ${[...new Set(value.metrics.latency.map(row => row.addedPlaybackDelaySamples))].join(', ')} samples; candidate budget max: ${Math.max(...value.metrics.latency.map(row => row.candidateBudgetSamples))} samples.`,
    `- 10-minute audio clock: ${value.metrics.soakClock.driftSamples?.toFixed(3) ?? 'unverified'} samples (${value.metrics.soakClock.driftPpm?.toFixed(3) ?? 'n/a'} ppm).`,
    `- Decoded reference lag endpoint drift/range: ${value.metrics.referenceLagEndpointDriftSamples ?? 'unverified'} / ${value.metrics.referenceLagRangeSamples ?? 'unverified'} samples.`, '',
    '## Double-talk', '',
    '| Сцена | Full-error improvement | Projected voice gain |', '|---|---:|---:|',
    ...value.metrics.doubleTalk.map(row => `| ${row.id} | ${row.fullErrorImprovementDb.toFixed(3)} dB | ${row.projectedVoiceGainDb.toFixed(3)} dB |`), '',
    '## Echo-only ERLE', '',
    '| Сцена | Окна ERLE |', '|---|---|',
    ...value.metrics.echoOnly.map(row => `| ${row.id} | ${row.windows.map(window => window.erleDb.toFixed(3)).join(', ')} dB |`), '',
    '## Noise-only growth', '',
    '| Сцена | Max RMS growth | Max peak growth |', '|---|---:|---:|',
    ...value.metrics.noise.map(row => `| ${row.id} | ${row.maxRmsGrowthDb.toFixed(3)} dB | ${row.maxPeakGrowthDb.toFixed(3)} dB |`), '',
    'Полные числа и sample-exact сравнения: `score.json`. Пороги заморожены до inference и не ослаблялись.',
  ]
  return lines.join('\n')
}

function readCapture(buffer) {
  if (buffer.length < 12) throw new Error('Short capture')
  const count = buffer.readUInt32LE(0)
  const rate = buffer.readUInt32LE(4)
  const channels = buffer.readUInt32LE(8)
  if (rate !== 48000 || channels !== 9 || buffer.length !== 12 + count * channels * 4) throw new Error('Invalid capture shape')
  const aligned = (buffer.byteOffset + 12) % 4 === 0
  const data = aligned ? new Float32Array(buffer.buffer, buffer.byteOffset + 12, count * channels) : null
  const result = []
  for (let channel = 0; channel < channels; channel++) {
    const samples = data ? data.subarray(channel * count, (channel + 1) * count) : new Float32Array(count)
    if (!data) for (let i = 0; i < count; i++) samples[i] = buffer.readFloatLE(12 + (channel * count + i) * 4)
    if (!samples.every(Number.isFinite)) throw new Error('Nonfinite capture sample')
    result.push(samples)
  }
  return result
}
function readSnapshots(buffer) {
  if (buffer.length < 28 || buffer.toString('ascii', 0, 4) !== 'AEC1') throw new Error('Invalid snapshots')
  const count = buffer.readUInt32LE(4)
  const rate = buffer.readUInt32LE(8)
  const channels = buffer.readUInt32LE(12)
  const samples = buffer.readUInt32LE(16)
  if (rate !== 48000 || channels !== 9 || buffer.length !== 24 + count * 4 + count * channels * samples * 4) throw new Error('Invalid snapshot shape')
  const data = new Float32Array(buffer.buffer, buffer.byteOffset + 24 + count * 4, count * channels * samples)
  return Array.from({ length: count }, (_, snapshot) => {
    const startFrame = buffer.readUInt32LE(24 + snapshot * 4)
    const snapshotChannels = Array.from({ length: channels }, (_, channel) => data.subarray((snapshot * channels + channel) * samples, (snapshot * channels + channel + 1) * samples))
    return { startFrame, channels: snapshotChannels }
  })
}
async function validateFrozen(value) {
  if (digest(await readFile(join(scripts, 'gates.json'))) !== value.gatesSha256) throw new Error('Gates changed after freeze')
  for (const [path, expected] of Object.entries(value.sources)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen source changed: ${path}`)
  for (const [path, expected] of Object.entries(value.inputs)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen input changed: ${path}`)
  if (digest(await readFile(resolve(repo, value.model.path))) !== value.model.sha256) throw new Error('Frozen model changed')
}

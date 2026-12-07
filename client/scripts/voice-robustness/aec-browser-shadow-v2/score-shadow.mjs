import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWrite, digest } from '../checkpoint.mjs'
import { readWav } from '../../wav.mjs'

const scripts = dirname(fileURLToPath(import.meta.url))
const repo = resolve(scripts, '../../../..')
const output = resolve(repo, 'output/aec-browser-shadow-v2-20261130')
const args = process.argv.slice(2)
function argument(name, fallback) { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback }
const captures = resolve(repo, argument('--captures', join(output, 'full')))
const lifecycleCaptures = resolve(repo, argument('--lifecycle-captures', join(output, 'lifecycle')))
const frozenBytes = await readFile(join(output, 'frozen-inputs.json'))
const frozen = JSON.parse(frozenBytes)
const gates = frozen.gates
const manifest = JSON.parse(await readFile(join(output, 'fixture-manifest.json'), 'utf8'))
await validateFrozen(frozen)
const policyRunPath = join(output, 'policy-run.json')
const policyRun = await access(policyRunPath).then(() => true, () => false) ? JSON.parse(await readFile(policyRunPath, 'utf8')) : null
const policyRows = new Map((policyRun?.rows ?? []).map(row => [row.id, row]))
const policyWaveCache = new Map()
const policyLifecyclePath = join(output, 'policy-lifecycle.json')
const policyLifecycle = await access(policyLifecyclePath).then(() => true, () => false) ? JSON.parse(await readFile(policyLifecyclePath, 'utf8')) : null
const records = [], missing = []
for (const scene of manifest.scenes) {
  const metadataPath = join(captures, `${scene.id}.metadata.json`)
  if (!await access(metadataPath).then(() => true, () => false)) { missing.push(scene.id); continue }
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
  if (metadata.provenanceSha256 !== digest(frozenBytes)) throw new Error(`Provenance mismatch: ${scene.id}`)
  const capturePath = join(captures, `${scene.id}.capture.f32`)
  const capture = await access(capturePath).then(() => true, () => false) ? readCapture(await readFile(capturePath)) : null
  const snapshotPath = join(captures, `${scene.id}.snapshots.f32`)
  const snapshots = await access(snapshotPath).then(() => true, () => false) ? readSnapshots(await readFile(snapshotPath)) : []
  const cleanupPath = join(captures, `${scene.id}.cleanup.json`)
  const cleanup = await access(cleanupPath).then(() => true, () => false) ? JSON.parse(await readFile(cleanupPath, 'utf8')) : null
  const record = { scene, metadata, capture, snapshots, cleanup }
  if (record.capture && policyRows.has(scene.id)) {
    record.policyBaseline = await policyWave(record, 'baseline')
    record.policyCandidate = await policyWave(record, 'candidate')
  }
  records.push(record)
}
const byId = new Map(records.map(record => [record.scene.id, record]))
const channel = { decodedReference: 0, referencePostGain: 1, sentReference: 2, microphone: 3, echoOnly: 4, near: 5, aec: 6, drySmart: 7, chainSmart: 8, correctedReference: 9 }
const gateResults = []
function gate(name, passed, details, verified = true) { gateResults.push({ name, status: !verified ? 'unverified' : passed ? 'pass' : 'fail', details }) }
function requireRecord(id) { const record = byId.get(id); if (!record?.capture) throw new Error(`Missing raw capture: ${id}`); return record }
function sourceOffset(metadata) { return metadata.sourceStartFrame - metadata.captureStartFrame }
function delayOf(metadata, branch) { const value = metadata[branch]?.stats?.playbackDelaySamples; if (!Number.isInteger(value) || value <= 0) throw new Error(`Missing SmartNet delay: ${branch}`); return value }
function _alignedSource(record, outputChannel, branch, startSeconds, endSeconds, extraDelay = 0) {
  const start = sourceOffset(record.metadata) + Math.round(startSeconds * 48000) + delayOf(record.metadata, branch) + extraDelay
  const length = Math.round((endSeconds - startSeconds) * 48000)
  if (start < 0 || start + length > record.capture[0].length) throw new Error(`Aligned range outside capture: ${record.scene.id}`)
  return record.capture[outputChannel].subarray(start, start + length)
}
function sourceRange(record, inputChannel, startSeconds, endSeconds) {
  const start = sourceOffset(record.metadata) + Math.round(startSeconds * 48000)
  return record.capture[inputChannel].subarray(start, start + Math.round((endSeconds - startSeconds) * 48000))
}
async function policyWave(record, suffix) {
  const row = policyRows.get(record.scene.id)
  const name = `${record.scene.id}--${suffix}.wav`
  if (!row?.files?.[name]) throw new Error(`Missing SmartNet v2 output: ${record.scene.id}/${suffix}`)
  const key = `${record.scene.id}/${suffix}`
  if (!policyWaveCache.has(key)) {
    const bytes = await readFile(join(output, 'policy-audio', name))
    if (digest(bytes) !== row.files[name]) throw new Error(`SmartNet v2 output hash mismatch: ${name}`)
    const wave = readWav(bytes)
    if (wave.sampleRate !== 48000 || !wave.samples.every(Number.isFinite)) throw new Error(`Invalid SmartNet v2 WAV: ${name}`)
    policyWaveCache.set(key, wave.samples)
  }
  return policyWaveCache.get(key)
}
function rms(samples) { let sum = 0; for (const value of samples) sum += value * value; return Math.sqrt(sum / Math.max(1, samples.length)) }
function peak(samples) { let maximum = 0; for (const value of samples) maximum = Math.max(maximum, Math.abs(value)); return maximum }
function db(value) { return 20 * Math.log10(Math.max(value, 1e-15)) }
function ratioDb(numerator, denominator) { return db(numerator) - db(denominator) }
function percentile(values, fraction) { if (!values.length) return null; const sorted = Float64Array.from(values).sort(); return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))] }
function median(values) { return percentile(values, .5) }
function _minimum(values) { const finite = values.filter(Number.isFinite); return finite.length ? Math.min(...finite) : null }
function maximum(values) { const finite = values.filter(Number.isFinite); return finite.length ? Math.max(...finite) : null }
function exactComparison(a, b) {
  const length = Math.min(a.length, b.length), aBits = new Uint32Array(a.buffer, a.byteOffset, a.length), bBits = new Uint32Array(b.buffer, b.byteOffset, b.length)
  let bitMismatches = 0, numericMismatches = 0, maxAbsoluteDifference = 0, firstMismatch = -1
  for (let i = 0; i < length; i++) { if (aBits[i] !== bBits[i]) { bitMismatches++; if (firstMismatch < 0) firstMismatch = i } if (a[i] !== b[i]) numericMismatches++; maxAbsoluteDifference = Math.max(maxAbsoluteDifference, Math.abs(a[i] - b[i])) }
  return { samples: length, bitMismatches, numericMismatches, maxAbsoluteDifference, firstMismatch, exact: length === a.length && length === b.length && bitMismatches === 0 }
}
function findExactLag(reference, delayed, center = 480, radius = 128, samples = 48000) {
  let best = null
  for (let lag = center - radius; lag <= center + radius; lag++) {
    let error = 0
    for (let i = 0; i < samples; i++) { const difference = reference[i] - delayed[i + lag]; error += difference * difference }
    if (!best || error < best.error || (error === best.error && Math.abs(lag - center) < Math.abs(best.lag - center))) best = { lag, error }
  }
  return { lagSamples: best.lag, lagMs: best.lag / 48, squaredError: best.error }
}
function fullError(output, target) {
  let dryEnergy = 0, chainEnergy = 0, cross = 0, targetEnergy = 0
  for (let i = 0; i < target.length; i++) { const dryError = output.dry[i] - target[i], chainError = output.chain[i] - target[i]; dryEnergy += dryError * dryError; chainEnergy += chainError * chainError; cross += output.chain[i] * target[i]; targetEnergy += target[i] * target[i] }
  const projection = cross / Math.max(targetEnergy, 1e-30)
  return { samples: target.length, dryErrorRms: Math.sqrt(dryEnergy / target.length), chainErrorRms: Math.sqrt(chainEnergy / target.length), fullErrorImprovementDb: ratioDb(Math.sqrt(dryEnergy / target.length), Math.sqrt(chainEnergy / target.length)), projectedVoiceGain: projection, projectedVoiceGainDb: db(projection), targetRms: rms(target) }
}
function compareBranches(record, startSeconds, endSeconds) {
  if (!record.policyBaseline || !record.policyCandidate) throw new Error(`Missing SmartNet v2 render: ${record.scene.id}`)
  const start = Math.round(startSeconds * 48000), length = Math.round((endSeconds - startSeconds) * 48000)
  return fullError({ dry: record.policyBaseline.subarray(start, start + length), chain: record.policyCandidate.subarray(start, start + length) }, sourceRange(record, channel.near, startSeconds, endSeconds))
}
function noEchoRecord(record) {
  const start = 4, end = record.scene.durationSeconds - 1, offset = sourceOffset(record.metadata)
  const mic = record.capture[channel.microphone].subarray(offset, offset + record.scene.durationSeconds * 48000)
  const aec = record.capture[channel.aec].subarray(offset + 480, offset + 480 + record.scene.durationSeconds * 48000)
  if (!record.policyBaseline || !record.policyCandidate) throw new Error(`Missing SmartNet v2 render: ${record.scene.id}`)
  const from = Math.round(start * 48000), length = Math.round((end - start) * 48000)
  return { bridgeLag: findExactLag(mic, record.capture[channel.aec], 480, 128, Math.min(48000, mic.length - 1024)), aecVsDry: exactComparison(aec, mic), smartnetAB: exactComparison(record.policyCandidate.subarray(from, from + length), record.policyBaseline.subarray(from, from + length)), referencePrePost: exactComparison(record.capture[channel.decodedReference], record.capture[channel.referencePostGain]), quality: compareBranches(record, start, end) }
}
function echoOnlyErle(record) {
  const offset = sourceOffset(record.metadata), windows = []
  for (const [start, end] of gates.hardGates.echoOnly.pauseWindowsSeconds) {
    const mic = record.capture[channel.microphone].subarray(offset + start * 48000, offset + end * 48000)
    const residual = record.capture[channel.aec].subarray(offset + 480 + start * 48000, offset + 480 + end * 48000)
    windows.push({ startSeconds: start, endSeconds: end, microphoneRms: rms(mic), residualRms: rms(residual), erleDb: ratioDb(rms(mic), rms(residual)) })
  }
  return windows
}
function disappearance(record) {
  const offset = sourceOffset(record.metadata), windows = []
  for (let start = 6; start < 15; start += .1) {
    const from = offset + Math.round(start * 48000), residual = record.capture[channel.aec].subarray(from + 480, from + 480 + 4800)
    windows.push({ startSeconds: Number(start.toFixed(1)), rms: rms(residual), peak: peak(residual) })
  }
  const pre = median(windows.filter(window => window.startSeconds >= 6 && window.startSeconds < 8).map(window => window.rms)), threshold = pre * .1
  let releaseLag = null
  for (let i = 0; i < windows.length; i++) if (windows[i].startSeconds >= 8 && windows.slice(i, i + 3).every(window => window.rms <= threshold)) { releaseLag = windows[i].startSeconds - 8; break }
  const post = windows.filter(window => window.startSeconds >= 9).map(window => ratioDb(pre, window.rms))
  let maxGrowthDb = -Infinity
  for (let i = 1; i < windows.length; i++) { const previous = windows[i - 1], current = windows[i]; if (current.startSeconds < 8 || previous.rms < 1e-7 || current.rms < 1e-7) continue; maxGrowthDb = Math.max(maxGrowthDb, ratioDb(current.rms, previous.rms)) }
  return { preEchoRms: pre, releaseLagSeconds: releaseLag, postErleDb: median(post), maxWindowGrowthDb: Number.isFinite(maxGrowthDb) ? maxGrowthDb : 0, windows }
}
function noiseGrowth(record) {
  const offset = sourceOffset(record.metadata), windows = []
  let maxRmsGrowthDb = -Infinity, maxPeakGrowthDb = -Infinity, worstRmsWindow = null, worstPeakWindow = null
  for (let start = 1; start < record.scene.durationSeconds - .2; start += .1) {
    const from = offset + Math.round(start * 48000), mic = record.capture[channel.microphone].subarray(from, from + 4800), processed = record.capture[channel.aec].subarray(from + 480, from + 480 + 4800)
    if (rms(mic) < 1e-8) continue
    const rmsGrowth = ratioDb(rms(processed), rms(mic)), peakGrowth = ratioDb(peak(processed), peak(mic))
    if (rmsGrowth > maxRmsGrowthDb) { maxRmsGrowthDb = rmsGrowth; worstRmsWindow = start } if (peakGrowth > maxPeakGrowthDb) { maxPeakGrowthDb = peakGrowth; worstPeakWindow = start }
    windows.push({ startSeconds: Number(start.toFixed(1)), rmsGrowthDb: rmsGrowth, peakGrowthDb: peakGrowth })
  }
  return { maxRmsGrowthDb, maxPeakGrowthDb, worstRmsWindow, worstPeakWindow, windows }
}
function resetStale(record) {
  const resetAt = record.scene.resetAtSeconds, start = resetAt + 2, end = record.scene.durationSeconds - 1, offset = sourceOffset(record.metadata)
  const mic = record.capture[channel.microphone].subarray(offset + start * 48000, offset + end * 48000), aec = record.capture[channel.aec].subarray(offset + 480 + start * 48000, offset + 480 + end * 48000)
  if (!record.policyBaseline || !record.policyCandidate) throw new Error(`Missing SmartNet v2 render: ${record.scene.id}`)
  const from = Math.round(start * 48000), length = Math.round((end - start) * 48000)
  const aecVsDry = exactComparison(aec, mic), smartnetAB = exactComparison(record.policyCandidate.subarray(from, from + length), record.policyBaseline.subarray(from, from + length))
  return { startSeconds: start, endSeconds: end, aecVsDry, smartnetAB, staleEchoSamples: aecVsDry.bitMismatches }
}
function maxCounter(history, key) { return Math.max(0, ...history.map(value => Number.isFinite(value[key]) ? value[key] : 0)) }
function lagScore(sent, decoded, lag, step) {
  const from = Math.max(0, lag), to = Math.min(sent.length, sent.length + lag)
  let cross = 0, sentEnergy = 0, decodedEnergy = 0
  for (let i = from; i < to; i += step) { const a = sent[i - lag], b = decoded[i]; cross += a * b; sentEnergy += a * a; decodedEnergy += b * b }
  return cross / Math.max(Math.sqrt(sentEnergy * decodedEnergy), 1e-30)
}
function correlationLag(sent, decoded) {
  const limit = 12000, stride = 8
  let coarse = { lag: 0, score: -Infinity }
  for (let lag = 0; lag <= limit; lag += stride) { const score = lagScore(sent, decoded, lag, stride); if (score > coarse.score) coarse = { lag, score } }
  let best = { ...coarse }
  for (let lag = Math.max(0, coarse.lag - stride * 2); lag <= Math.min(limit, coarse.lag + stride * 2); lag++) { const score = lagScore(sent, decoded, lag, 1); if (score > best.score) best = { lag, score } }
  return { lagSamples: best.lag, lagMs: best.lag / 48, correlation: best.score }
}
function clockMetrics(record) {
  const metadata = record.metadata, anchors = metadata.clockSamples ?? []
  const timestampAnchors = anchors.filter(value => value.outputTimestamp && Number.isFinite(value.outputTimestamp.contextTime) && Number.isFinite(value.outputTimestamp.performanceTime))
  let rawOutputClockDriftSamples = null
  if (timestampAnchors.length >= 2) {
    const first = timestampAnchors[0], last = timestampAnchors.at(-1)
    rawOutputClockDriftSamples = (last.outputTimestamp.contextTime - first.outputTimestamp.contextTime) * 48000 - (last.outputTimestamp.performanceTime - first.outputTimestamp.performanceTime) * 48
  }
  return {
    anchors: anchors.length, outputTimestampAnchors: timestampAnchors.length,
    capturedFrames: metadata.capturedFrames,
    expectedFrames: Math.round(record.scene.durationSeconds * 48000),
    captureFrameDriftSamples: metadata.capturedFrames - Math.round(record.scene.durationSeconds * 48000),
    sourceLeadSamples: metadata.sourceStartFrame - metadata.captureStartFrame,
    sourceMappingErrorSamples: Number.isInteger(metadata.aecFirstProcessFrame) ? Math.abs((metadata.sourceStartFrame - metadata.aecFirstProcessFrame) % 480) : null,
    sourceLeadValid: metadata.sourceStartFrame - metadata.captureStartFrame >= 480 && metadata.sourceStartFrame - metadata.captureStartFrame < 960,
    rawOutputClockDriftSamples,
    rawOutputClockDriftPpm: rawOutputClockDriftSamples === null ? null : rawOutputClockDriftSamples / (record.scene.durationSeconds * 48000) * 1e6,
  }
}

const noEcho = {}
for (const id of gates.hardGates.noEchoExact.scenes) if (byId.has(id)) noEcho[id] = noEchoRecord(requireRecord(id))
const referenceExact = Object.values(noEcho).every(value => value.referencePrePost.exact)
const identityPass = frozen.model.sha256 === frozen.model.sidecar.sha256 && frozen.model.path.endsWith('smartnet-v54-clicks-v1.onnx') && frozen.candidate.path === 'client/scripts/voice-robustness/shared-selected-delay-return-v2.ts' && !!frozen.sources['client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts']
gate('identity/frozen-current-model', identityPass, { modelSha256: frozen.model.sha256, candidateSha256: frozen.candidate.sha256, smartnetPolicySha256: frozen.sources['client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts'], v1Preservation: frozen.preservation })
const expectedPolicyScenes = manifest.scenes.filter(scene => scene.captureMode !== 'telemetry').length
const policyRowsComplete = policyRun?.rows?.filter(row => !row.skipped) ?? []
gate('policy/smartnet-v2-render-complete', !!policyRun && policyRun.complete && policyRun.failures.length === 0 && policyRowsComplete.length === expectedPolicyScenes && policyRowsComplete.every(row => row.restorationAlignmentSamples === 304 && row.candidate?.restoration), { expectedScenes: expectedPolicyScenes, rows: policyRowsComplete.length, failures: policyRun?.failures, candidateSha256: policyRun?.candidateSha256, smartnetPolicySha256: policyRun?.smartnetPolicySha256 }, !!policyRun)
const wiringFailures = []
for (const record of records) {
  const value = record.metadata.wiring
  if (!value || value.remoteAudioTracks !== 1 || value.remoteVideoTracks !== 0 || value.peerAOutboundAudioTracks !== 1 || value.peerAOutboundVideoTracks !== 0 || value.peerBOutboundTracks !== 0 || value.htmlAudioVolume !== 1 || value.htmlAudioMuted || value.htmlAudioPaused || value.deafened || value.feedbackDucked || value.screenAudio || value.selfDownlink || value.getUserMediaCalls !== 0 || value.aecOutputConnectedToPeerOrDestination || !value.referenceTapBeforeAnalyserAndGain || value.referenceGain !== 1 || value.microphoneMixGain !== 1 || !value.correctedReferenceFeedsAecAndEcho || value.offlineSidechainChannels !== 3 || value.offlineFixedBridgeSamples !== 480 || value.offlineRestorationAlignmentSamples !== 304 || record.metadata.smartNetPolicyIdentity?.sha256 !== frozen.sources['client/scripts/voice-robustness/aec-shadow-current-smartnet-v2.ts']) wiringFailures.push(record.scene.id)
}
gate('wiring/one-decoded-remote-track-recorder-only', records.length === manifest.scenes.length && wiringFailures.length === 0, { scenes: records.length, failures: wiringFailures })
gate('wiring/reference-post-gain-bit-exact', referenceExact, Object.fromEntries(Object.entries(noEcho).map(([id, value]) => [id, value.referencePrePost])))
const parityFailures = records.filter(record => record.scene.vadMode !== 'production').filter(record => record.metadata.dry.stats.vad !== 'unavailable' || record.metadata.chain.stats.vad !== 'unavailable' || record.metadata.dry.stats.pauseGate?.vadState !== 'unavailable' || record.metadata.chain.stats.pauseGate?.vadState !== 'unavailable' || record.metadata.dry.stats.pauseSuppression !== 'active' || record.metadata.chain.stats.pauseSuppression !== 'active' || record.metadata.vadWorkerIntercepts < 2).map(record => record.scene.id)
gate('vad/parity-optional-vad-disabled-both', parityFailures.length === 0, { failures: parityFailures, scenes: records.filter(record => record.scene.vadMode !== 'production').map(record => ({ id: record.scene.id, intercepts: record.metadata.vadWorkerIntercepts, dryVad: record.metadata.dry.stats.vad, chainVad: record.metadata.chain.stats.vad })) })
const exactFailures = Object.entries(noEcho).filter(([, value]) => value.bridgeLag.lagSamples !== 480 || !value.aecVsDry.exact || !value.smartnetAB.exact).map(([id]) => id)
gate('no-echo/exact-480-sample-controls', Object.keys(noEcho).length === gates.hardGates.noEchoExact.scenes.length && exactFailures.length === 0, { scenes: noEcho, failures: exactFailures })
const nearSpeech = ['no-echo-normal', 'no-echo-quiet'].filter(id => byId.has(id)).map(id => ({ id, ...compareBranches(requireRecord(id), 4, requireRecord(id).scene.durationSeconds - 1) }))
gate('quality/near-speech', nearSpeech.length === 2 && nearSpeech.every(value => value.fullErrorImprovementDb >= -gates.hardGates.nearSpeech.maxFullErrorRegressionDb && value.projectedVoiceGainDb >= gates.hardGates.nearSpeech.minProjectedVoiceGainDb), { scenes: nearSpeech })
const doubleTalk = ['double-talk-direct', 'double-talk-room'].filter(id => byId.has(id)).map(id => ({ id, ...compareBranches(requireRecord(id), 4, requireRecord(id).scene.durationSeconds - 1) }))
gate('quality/double-talk', doubleTalk.length === 2 && doubleTalk.every(value => value.fullErrorImprovementDb >= (value.id.endsWith('direct') ? gates.hardGates.doubleTalk.minDirectFullErrorImprovementDb : gates.hardGates.doubleTalk.minRoomFullErrorImprovementDb) && value.projectedVoiceGainDb >= gates.hardGates.doubleTalk.minProjectedVoiceGainDb), { scenes: doubleTalk })
const echoOnly = ['echo-only-direct', 'echo-only-room'].filter(id => byId.has(id)).map(id => ({ id, windows: echoOnlyErle(requireRecord(id)) }))
gate('quality/echo-only-erle', echoOnly.length === 2 && echoOnly.every(value => value.windows.every(window => window.erleDb >= (value.id.endsWith('direct') ? gates.hardGates.echoOnly.minDirectErleDb : gates.hardGates.echoOnly.minRoomErleDb))), { scenes: echoOnly })
const disappearanceResult = byId.has('echo-disappears') ? disappearance(requireRecord('echo-disappears')) : null
gate('quality/echo-disappearance', !!disappearanceResult && disappearanceResult.releaseLagSeconds !== null && disappearanceResult.releaseLagSeconds <= gates.hardGates.disappearance.maxReleaseLagSeconds && disappearanceResult.postErleDb >= gates.hardGates.disappearance.minPostErleDb && disappearanceResult.maxWindowGrowthDb <= gates.hardGates.disappearance.maxWindowGrowthDb, disappearanceResult)
const noiseIds = ['noise-colored', 'noise-fan', 'noise-clicks-soft', 'noise-clicks-strong', 'noise-nonlinear']
const noise = noiseIds.filter(id => byId.has(id)).map(id => ({ id, ...noiseGrowth(requireRecord(id)) }))
gate('quality/noise-only-growth', noise.length === noiseIds.length && noise.every(value => value.maxRmsGrowthDb <= gates.hardGates.noiseOnly.maxRmsGrowthDb && value.maxPeakGrowthDb <= gates.hardGates.noiseOnly.maxPeakGrowthDb), { scenes: noise })

const productionVad = byId.get('production-vad-characterization')
const productionVadDetails = productionVad ? { id: productionVad.scene.id, dryVad: productionVad.metadata.dry.stats.vad, chainVad: productionVad.metadata.chain.stats.vad, intercepts: productionVad.metadata.vadWorkerIntercepts, noEcho: noEchoRecord(productionVad), dryStats: productionVad.metadata.dry.stats, chainStats: productionVad.metadata.chain.stats } : null
gate('vad/production-characterization-complete', !!productionVad && productionVad.metadata.dry.stats.vad === 'active' && productionVad.metadata.chain.stats.vad === 'active' && productionVad.metadata.vadWorkerIntercepts === 0, productionVadDetails)

const smartNetRuntime = records.map(record => {
  const dryP95 = median(record.metadata.dry.history.map(value => value.inferenceP95).filter(Number.isFinite)), chainP95 = median(record.metadata.chain.history.map(value => value.inferenceP95).filter(Number.isFinite))
  return { id: record.scene.id, dryP95Ms: dryP95, chainP95Ms: chainP95, p95Ratio: chainP95 / dryP95,
    dry: Object.fromEntries(['underruns', 'underrunSamples', 'lateBlocks', 'bypassSamples'].map(key => [key, maxCounter(record.metadata.dry.history, key)])),
    chain: Object.fromEntries(['underruns', 'underrunSamples', 'lateBlocks', 'bypassSamples'].map(key => [key, maxCounter(record.metadata.chain.history, key)])),
    failures: record.metadata.dry.failures.length + record.metadata.chain.failures.length }
})
const aecSceneTiming = records.map(record => ({ id: record.scene.id, ...record.metadata.aec.stats.timing, coldConfirmed: record.metadata.aec.stats.coldConfirmed, preciseReturn: record.metadata.aec.stats.preciseReturn, returnAbsent: record.metadata.aec.stats.returnAbsent, removedPower: record.metadata.aec.stats.removedPower, lateBlocks: record.metadata.aec.stats.lateBlocks, bypassSamples: record.metadata.aec.stats.bypassSamples, failures: record.metadata.aec.stats.failureCount + record.metadata.aec.failures.length, frameGaps: record.metadata.aec.stats.frameGaps }))
const aecP95 = maximum(aecSceneTiming.map(value => value.p95Ms)), aecP99 = maximum(aecSceneTiming.map(value => value.p99Ms))
const maxP95Ratio = Math.max(0, ...smartNetRuntime.map(value => Number.isFinite(value.p95Ratio) ? value.p95Ratio : Infinity))
let runtimeTotals = { underruns: 0, underrunSamples: 0, lateBlocks: 0, bypassSamples: 0, failures: 0, aecLateBlocks: 0, aecBypassSamples: 0, aecFrameGaps: 0 }
for (const value of smartNetRuntime) { runtimeTotals.underruns += value.dry.underruns + value.chain.underruns; runtimeTotals.underrunSamples += value.dry.underrunSamples + value.chain.underrunSamples; runtimeTotals.lateBlocks += value.dry.lateBlocks + value.chain.lateBlocks; runtimeTotals.bypassSamples += value.dry.bypassSamples + value.chain.bypassSamples; runtimeTotals.failures += value.failures }
for (const value of aecSceneTiming) { runtimeTotals.aecLateBlocks += value.lateBlocks; runtimeTotals.aecBypassSamples += value.bypassSamples; runtimeTotals.failures += value.failures; runtimeTotals.aecFrameGaps += value.frameGaps }
gate('policy/candidate-telemetry-present', aecSceneTiming.length === records.length && aecSceneTiming.every(value => typeof value.coldConfirmed === 'boolean' && typeof value.preciseReturn === 'boolean' && typeof value.returnAbsent === 'boolean' && Number.isFinite(value.removedPower)), { scenes: aecSceneTiming })
gate('cpu/aec-p95-p99', aecP95 !== null && aecP95 <= gates.hardGates.cpuRuntime.aecMaxP95Ms && aecP99 <= gates.hardGates.cpuRuntime.aecMaxP99Ms, { worstSceneP95Ms: aecP95, worstSceneP99Ms: aecP99, scenes: aecSceneTiming })
gate('cpu/smartnet-p95-not-worse', maxP95Ratio <= gates.hardGates.cpuRuntime.smartNetCandidateP95MaxRatioToBaseline, { maxRatio: maxP95Ratio, scenes: smartNetRuntime })

const latency = records.map(record => ({ id: record.scene.id, bridgeDeclaredSamples: record.metadata.bridgeDelaySamples, dryPlaybackDelaySamples: delayOf(record.metadata, 'dry'), chainPlaybackDelaySamples: delayOf(record.metadata, 'chain'), addedPlaybackDelaySamples: delayOf(record.metadata, 'chain') - delayOf(record.metadata, 'dry'), candidateBudgetSamples: delayOf(record.metadata, 'chain') + 480 }))
const measuredAddedDelays = Object.fromEntries(Object.entries(noEcho).map(([id, value]) => [id, value.bridgeLag.lagSamples]))
gate('latency/fixed-480-and-budget', latency.every(value => value.bridgeDeclaredSamples === 480 && value.addedPlaybackDelaySamples === 0 && value.candidateBudgetSamples <= gates.hardGates.latency.maxCandidateBudgetSamples) && Object.values(measuredAddedDelays).every(delay => delay === 480), { scenes: latency, measuredAddedContentDelaySamples: measuredAddedDelays })

const soak = byId.get('soak-10m')
const soakClock = soak ? clockMetrics(soak) : null
const tenMinute = !!soak && soak.scene.durationSeconds >= gates.hardGates.clock.soakMinimumSeconds && soak.metadata.capturedFrames >= 600 * 48000
gate('clock/ten-minute-audio-context-sample-clock', tenMinute && soakClock.outputTimestampAnchors >= 2 && Math.abs(soakClock.captureFrameDriftSamples) <= gates.hardGates.clock.maxCaptureFrameDriftSamples && soakClock.sourceMappingErrorSamples <= gates.hardGates.clock.maxSourceMappingErrorSamples && soakClock.sourceLeadValid, soakClock, tenMinute)
const referenceRows = soak ? soak.snapshots.map(snapshot => ({ startFrame: snapshot.startFrame, endFrame: snapshot.endFrame, raw: correlationLag(snapshot.channels[channel.sentReference], snapshot.channels[channel.decodedReference]), corrected: correlationLag(snapshot.channels[channel.sentReference], snapshot.channels[channel.correctedReference]) })) : []
const correctedEndpointDrift = referenceRows.length >= 2 ? referenceRows.at(-1).corrected.lagSamples - referenceRows[0].corrected.lagSamples : null
const correctedRange = referenceRows.length >= 2 ? Math.max(...referenceRows.map(value => value.corrected.lagSamples)) - Math.min(...referenceRows.map(value => value.corrected.lagSamples)) : null
const rawEndpointDrift = referenceRows.length >= 2 ? referenceRows.at(-1).raw.lagSamples - referenceRows[0].raw.lagSamples : null
const liveRows = soak?.metadata.aligner?.liveReferenceRows ?? []
const trackingComplete = liveRows.length >= gates.hardGates.clock.minimumReferenceSnapshots && liveRows.every(value => value.requestedCorrectionSamples === Math.max(0, Math.min(2400, value.targetLagSamples - value.rawLagSamples)))
gate('clock/decoded-reference-lag-tracked-and-corrected', tenMinute && referenceRows.length >= gates.hardGates.clock.minimumReferenceSnapshots && trackingComplete && correctedEndpointDrift !== null && Math.abs(correctedEndpointDrift) <= gates.hardGates.clock.maxDecodedReferenceLagDriftSamples && correctedRange <= gates.hardGates.clock.maxDecodedReferenceLagDriftSamples, { rawEndpointDriftSamples: rawEndpointDrift, correctedEndpointDriftSamples: correctedEndpointDrift, correctedRangeSamples: correctedRange, targetLagSamples: soak?.metadata.aligner?.targetLagSamples, correctionEvents: soak?.metadata.aligner?.correctionEvents, liveRows, snapshots: referenceRows }, tenMinute)

const resetResult = byId.has('reset-stale') ? resetStale(requireRecord('reset-stale')) : null
const cleanupFailures = records.filter(record => !record.cleanup || !record.cleanup.contextClosed || record.cleanup.postDisposeMessages !== 0).map(record => record.scene.id)
gate('reset-dispose/stale-echo-and-fresh-instance', !!resetResult && resetResult.staleEchoSamples === 0 && resetResult.aecVsDry.exact && resetResult.smartnetAB.exact && noEcho['dispose-recreate']?.aecVsDry.exact && noEcho['dispose-recreate']?.smartnetAB.exact && cleanupFailures.length === 0, { reset: resetResult, freshInstance: noEcho['dispose-recreate'], cleanupFailures })

const lifecycleResultPath = join(lifecycleCaptures, 'lifecycle-100.json')
const lifecycleProbePath = join(lifecycleCaptures, 'lifecycle-100.probes.f32')
const lifecycleResult = await access(lifecycleResultPath).then(() => true, () => false) ? JSON.parse(await readFile(lifecycleResultPath, 'utf8')) : null
const lifecycleProbes = await access(lifecycleProbePath).then(() => true, () => false) ? readLifecycleProbes(await readFile(lifecycleProbePath)) : null
let lifecycleRows = [], lifecycleFailures = []
if (lifecycleResult && lifecycleProbes) {
  const required = gates.hardGates.resetDispose.requiredEventsPerCycle
  lifecycleRows = lifecycleResult.cycles.map((row, index) => {
    const probe = lifecycleProbes[index], aecVsNear = exactComparison(probe[1], probe[0]), smartnetAB = exactComparison(probe[3], probe[2])
    return { ...row, independentlyScored: { aecVsNear, smartnetAB, staleEchoSamples: aecVsNear.bitMismatches }, eventsComplete: required.every(event => row.events?.includes(event)) }
  })
  lifecycleFailures = lifecycleRows.filter(row => row.runtimeFailure || !row.eventsComplete || !row.independentlyScored.aecVsNear.exact || !row.independentlyScored.smartnetAB.exact || row.independentlyScored.staleEchoSamples !== 0 || row.postDisposeMessages !== 0 || row.runtimeFailures !== 0 || !(row.aecUpdatesBeforeReset > 0)).map(row => ({ cycle: row.cycle, runtimeFailure: row.runtimeFailure, eventsComplete: row.eventsComplete, aecVsNear: row.independentlyScored.aecVsNear, smartnetAB: row.independentlyScored.smartnetAB, postDisposeMessages: row.postDisposeMessages, runtimeFailures: row.runtimeFailures, aecUpdatesBeforeReset: row.aecUpdatesBeforeReset }))
  for (const row of lifecycleRows) {
    runtimeTotals.underruns += (row.dryStats?.underruns ?? 0) + (row.chainStats?.underruns ?? 0)
    runtimeTotals.underrunSamples += (row.dryStats?.underrunSamples ?? 0) + (row.chainStats?.underrunSamples ?? 0)
    runtimeTotals.lateBlocks += (row.dryStats?.lateBlocks ?? 0) + (row.chainStats?.lateBlocks ?? 0) + (row.aecStats?.lateBlocks ?? 0)
    runtimeTotals.bypassSamples += (row.dryStats?.bypassSamples ?? 0) + (row.chainStats?.bypassSamples ?? 0) + (row.aecStats?.bypassSamples ?? 0)
    runtimeTotals.aecLateBlocks += row.aecStats?.lateBlocks ?? 0
    runtimeTotals.aecBypassSamples += row.aecStats?.bypassSamples ?? 0
    runtimeTotals.aecFrameGaps += row.aecStats?.frameGaps ?? 0
    runtimeTotals.failures += row.runtimeFailures ?? 0
  }
}
gate('reset-dispose/100-lifecycle-cycles-zero-stale', !!lifecycleResult && lifecycleResult.complete && lifecycleRows.length === 100 && lifecycleProbes?.length === 100 && lifecycleFailures.length === 0 && lifecycleResult.failures.length === 0 && !!policyLifecycle && policyLifecycle.complete && policyLifecycle.rows.length === 100 && policyLifecycle.failures.length === 0, { cycles: lifecycleRows.length, probes: lifecycleProbes?.length ?? 0, failures: lifecycleFailures.slice(0, 20), resultFailures: lifecycleResult?.failures, policyLifecycleFailures: policyLifecycle?.failures, vadWorkerIntercepts: lifecycleResult?.vadWorkerIntercepts }, !!lifecycleResult && !!lifecycleProbes && !!policyLifecycle)
const lifecycleTimings = lifecycleRows.map(row => ({ cycle: row.cycle, ...row.aecStats?.timing }))
const lifecycleAecP95 = maximum(lifecycleTimings.map(value => value.p95Ms)), lifecycleAecP99 = maximum(lifecycleTimings.map(value => value.p99Ms))
gate('cpu/lifecycle-aec-p95-p99', lifecycleAecP95 !== null && lifecycleAecP95 <= gates.hardGates.cpuRuntime.aecMaxP95Ms && lifecycleAecP99 <= gates.hardGates.cpuRuntime.aecMaxP99Ms, { worstCycleP95Ms: lifecycleAecP95, worstCycleP99Ms: lifecycleAecP99 })
gate('runtime/zero-underrun-late-bypass-failure', runtimeTotals.underruns === 0 && runtimeTotals.underrunSamples === 0 && runtimeTotals.lateBlocks === 0 && runtimeTotals.bypassSamples === 0 && runtimeTotals.aecLateBlocks === 0 && runtimeTotals.aecBypassSamples === 0 && runtimeTotals.aecFrameGaps === 0 && runtimeTotals.failures === 0, runtimeTotals)
gate('physical-listening/out-of-scope', false, gates.hardGates.physicalListening, false)

const browserFailed = gateResults.filter(value => value.status === 'fail' && !value.name.startsWith('physical-listening/')).map(value => value.name)
const browserUnverified = gateResults.filter(value => value.status === 'unverified' && !value.name.startsWith('physical-listening/')).map(value => value.name)
const browserDecision = browserFailed.length || browserUnverified.length || missing.length ? 'NO-GO' : 'GO-BROWSER-RESEARCH-ONLY'
const score = {
  id: frozen.id, scoredAtUtc: new Date().toISOString(), captures, lifecycleCaptures,
  complete: missing.length === 0 && records.length === manifest.scenes.length && !!lifecycleResult && !!lifecycleProbes && !!policyRun && !!policyLifecycle,
  missingScenes: missing, frozenInputsSha256: digest(frozenBytes), scorerSha256: digest(await readFile(fileURLToPath(import.meta.url))),
  browserDecision, productionDecision: 'NO-GO', allPredeclaredGatesPassed: gateResults.every(value => value.status === 'pass'),
  decisionReason: 'Research-only browser evidence. Any failed/unverified hard gate is NO-GO; physical/listening and production rollout are not authorized.',
  failedGates: gateResults.filter(value => value.status === 'fail').map(value => value.name), unverifiedGates: gateResults.filter(value => value.status === 'unverified').map(value => value.name), gates: gateResults,
  metrics: { policy: { complete: policyRun?.complete ?? false, candidateSha256: policyRun?.candidateSha256, smartnetPolicySha256: policyRun?.smartnetPolicySha256, restorations: policyRowsComplete.map(row => ({ id: row.id, alignmentSamples: row.restorationAlignmentSamples, restoration: row.candidate?.restoration })), lifecycle: policyLifecycle }, noEcho, nearSpeech, doubleTalk, echoOnly, disappearance: disappearanceResult, noise, productionVad: productionVadDetails, aec: { worstSceneP95Ms: aecP95, worstSceneP99Ms: aecP99, scenes: aecSceneTiming, lifecycleWorstP95Ms: lifecycleAecP95, lifecycleWorstP99Ms: lifecycleAecP99 }, smartNetRuntime, runtimeTotals, latency, soakClock, rawReferenceEndpointDriftSamples: rawEndpointDrift, correctedReferenceEndpointDriftSamples: correctedEndpointDrift, correctedReferenceRangeSamples: correctedRange, referenceRows, reset: resetResult, lifecycle: { cycles: lifecycleRows.length, failures: lifecycleFailures, rows: lifecycleRows } },
}
const artifacts = {}
for (const directory of [captures, lifecycleCaptures]) for (const file of await readdir(directory)) if (/\.(?:f32|json|log)$/.test(file)) artifacts[relative(repo, join(directory, file)).replaceAll('\\', '/')] = digest(await readFile(join(directory, file)))
for (const file of ['policy-run.json', 'policy-lifecycle.json']) if (await access(join(output, file)).then(() => true, () => false)) artifacts[`output/aec-browser-shadow-v2-20261130/${file}`] = digest(await readFile(join(output, file)))
if (await access(join(output, 'policy-audio')).then(() => true, () => false)) for (const file of await readdir(join(output, 'policy-audio'))) if (file.endsWith('.wav')) artifacts[`output/aec-browser-shadow-v2-20261130/policy-audio/${file}`] = digest(await readFile(join(output, 'policy-audio', file)))
score.artifacts = artifacts
await atomicWrite(join(output, 'score.json'), JSON.stringify(score, null, 2))
await atomicWrite(join(output, 'report.md'), renderReport(score))
console.log(JSON.stringify({ browserDecision, productionDecision: score.productionDecision, failedGates: score.failedGates, unverifiedGates: score.unverifiedGates, score: join(output, 'score.json') }, null, 2))
if (!score.complete || browserDecision !== 'GO-BROWSER-RESEARCH-ONLY') process.exitCode = 2

function renderReport(value) {
  const lines = ['# AEC browser shadow v2 — 30.11.2026', '', `Browser: **${value.browserDecision}**; production: **${value.productionDecision}**.`, '', `Сцен: ${value.metrics.latency.length}; missing: ${value.missingScenes.join(', ') || 'нет'}.`, '', '| Gate | Статус |', '|---|---|', ...value.gates.map(item => `| ${item.name} | ${item.status} |`), '', '## Ключевые метрики', '',
    `- AEC worst scene p95/p99: ${value.metrics.aec.worstSceneP95Ms?.toFixed(4) ?? 'n/a'} / ${value.metrics.aec.worstSceneP99Ms?.toFixed(4) ?? 'n/a'} ms; lifecycle: ${value.metrics.aec.lifecycleWorstP95Ms?.toFixed(4) ?? 'n/a'} / ${value.metrics.aec.lifecycleWorstP99Ms?.toFixed(4) ?? 'n/a'} ms.`,
    `- Runtime totals: ${JSON.stringify(value.metrics.runtimeTotals)}.`,
    `- SmartNet v2 policy render: ${value.metrics.policy.complete ? 'complete' : 'missing/failed'}; restoration scenes: ${value.metrics.policy.restorations.length}; alignment: 304 samples.`,
    `- Fixed bridge: ${[...new Set(value.metrics.latency.map(row => row.addedPlaybackDelaySamples))].join(', ')} samples added SmartNet playout; candidate budget max: ${Math.max(...value.metrics.latency.map(row => row.candidateBudgetSamples))} samples.`,
    `- 10-minute sample-clock frame drift: ${value.metrics.soakClock?.captureFrameDriftSamples ?? 'n/a'} samples; source mapping error: ${value.metrics.soakClock?.sourceMappingErrorSamples ?? 'n/a'} samples; getOutputTimestamp anchors: ${value.metrics.soakClock?.outputTimestampAnchors ?? 'n/a'}.`,
    `- Raw output-timestamp/performance clock diagnostic: ${value.metrics.soakClock?.rawOutputClockDriftSamples?.toFixed(3) ?? 'n/a'} samples (${value.metrics.soakClock?.rawOutputClockDriftPpm?.toFixed(3) ?? 'n/a'} ppm); не используется для накопления capture samples.`,
    `- Decoded reference raw endpoint drift: ${value.metrics.rawReferenceEndpointDriftSamples ?? 'n/a'} samples; corrected endpoint/range: ${value.metrics.correctedReferenceEndpointDriftSamples ?? 'n/a'} / ${value.metrics.correctedReferenceRangeSamples ?? 'n/a'} samples.`,
    `- Lifecycle: ${value.metrics.lifecycle.cycles} cycles; independently scored failures: ${value.metrics.lifecycle.failures.length}.`, '', '## Double-talk', '', '| Сцена | Full-error improvement | Projected voice gain |', '|---|---:|---:|', ...value.metrics.doubleTalk.map(row => `| ${row.id} | ${row.fullErrorImprovementDb.toFixed(3)} dB | ${row.projectedVoiceGainDb.toFixed(3)} dB |`), '', '## Echo-only ERLE', '', '| Сцена | Окна ERLE |', '|---|---|', ...value.metrics.echoOnly.map(row => `| ${row.id} | ${row.windows.map(window => window.erleDb.toFixed(3)).join(', ')} dB |`), '', '## Noise-only growth', '', '| Сцена | Max RMS growth | Max peak growth |', '|---|---:|---:|', ...value.metrics.noise.map(row => `| ${row.id} | ${row.maxRmsGrowthDb.toFixed(3)} dB | ${row.maxPeakGrowthDb.toFixed(3)} dB |`), '', 'Полные числа и sample-exact сравнения: `score.json`. Пороги заморожены до inference и не ослаблялись.']
  return lines.join('\n')
}
function readCapture(buffer) {
  if (buffer.length < 12) throw new Error('Short capture')
  const count = buffer.readUInt32LE(0), rate = buffer.readUInt32LE(4), channels = buffer.readUInt32LE(8)
  if (rate !== 48000 || channels !== 10 || buffer.length !== 12 + count * channels * 4) throw new Error('Invalid capture shape')
  const result = []
  for (let channelIndex = 0; channelIndex < channels; channelIndex++) { const samples = new Float32Array(count); for (let i = 0; i < count; i++) samples[i] = buffer.readFloatLE(12 + (channelIndex * count + i) * 4); if (!samples.every(Number.isFinite)) throw new Error('Nonfinite capture sample'); result.push(samples) }
  return result
}
function readSnapshots(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 0, 4) !== 'AEC2') throw new Error('Invalid snapshots')
  const count = buffer.readUInt32LE(4), rate = buffer.readUInt32LE(8), channels = buffer.readUInt32LE(12), samples = buffer.readUInt32LE(16), dataOffset = 24 + count * 8
  if (rate !== 48000 || channels !== 10 || buffer.length !== dataOffset + count * channels * samples * 4) throw new Error('Invalid snapshot shape')
  return Array.from({ length: count }, (_, snapshot) => ({ startFrame: buffer.readUInt32LE(24 + snapshot * 8), endFrame: buffer.readUInt32LE(28 + snapshot * 8), channels: Array.from({ length: channels }, (_, channelIndex) => { const result = new Float32Array(samples); for (let i = 0; i < samples; i++) result[i] = buffer.readFloatLE(dataOffset + (snapshot * channels + channelIndex) * samples * 4 + i * 4); return result }) }))
}
function readLifecycleProbes(buffer) {
  if (buffer.length < 24 || buffer.toString('ascii', 0, 4) !== 'AECL') throw new Error('Invalid lifecycle probes')
  const count = buffer.readUInt32LE(4), rate = buffer.readUInt32LE(8), channels = buffer.readUInt32LE(12), samples = buffer.readUInt32LE(16)
  if (rate !== 48000 || channels !== 4 || samples !== 19200 || count !== 100 || buffer.length !== 24 + count * channels * samples * 4) throw new Error('Invalid lifecycle probe shape')
  return Array.from({ length: count }, (_, cycle) => Array.from({ length: channels }, (_, channelIndex) => { const result = new Float32Array(samples); for (let i = 0; i < samples; i++) result[i] = buffer.readFloatLE(24 + (cycle * channels + channelIndex) * samples * 4 + i * 4); return result }))
}
async function validateFrozen(value) {
  if (digest(await readFile(join(scripts, 'gates.json'))) !== value.gatesSha256) throw new Error('Gates changed after freeze')
  for (const [path, expected] of Object.entries(value.sources)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen source changed: ${path}`)
  for (const [path, expected] of Object.entries(value.inputs)) if (digest(await readFile(resolve(repo, path))) !== expected) throw new Error(`Frozen input changed: ${path}`)
  if (digest(await readFile(resolve(repo, value.model.path))) !== value.model.sha256) throw new Error('Frozen model changed')
}

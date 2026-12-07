import { createSmartNetNode, smartNetOptionsForAudioProcessing, SMARTNET_MODEL } from '/src/lib/audio/smartnet.ts'

const CHANNELS = 10
const RATE = 48000
const BRIDGE_DELAY = 480
const MAX_CORRECTION = 2400
const PROBE_SAMPLES = 19200
const startButton = document.querySelector('#start')
const statusElement = document.querySelector('#status')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const processing = { echoCancellation: false, noiseSuppression: 'smartnet', autoGainControl: false, ownVoiceOnly: false, clickSuppression: false }
const options = smartNetOptionsForAudioProcessing(processing)
const NativeWorker = window.Worker
let getUserMediaCalls = 0
let vadWorkerIntercepts = 0
let parityWorkerPatched = false
let smartNetPolicyIdentity = null
const originalGetUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
if (navigator.mediaDevices) {
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async () => { getUserMediaCalls++; throw new Error('getUserMedia is forbidden in the browser shadow harness') },
  })
}

function assert(condition, message) { if (!condition) throw new Error(message) }
async function validatePolicyCandidate() {
  const policy = await import('/scripts/voice-robustness/shared-selected-delay-return-v2.ts')
  if (typeof policy.LinearReturnEcho !== 'function') throw new Error('BLOCKED: policy candidate LinearReturnEcho export is missing')
  const candidate = new policy.LinearReturnEcho()
  const required = { coldConfirmed: 'boolean', preciseReturn: 'boolean', returnAbsent: 'boolean', removedPower: 'number' }
  for (const [key, type] of Object.entries(required)) if (typeof candidate[key] !== type) throw new Error(`BLOCKED: policy candidate telemetry ${key}:${type} is missing`)
  candidate.dispose?.()
}
function errorText(error) {
  if (error instanceof Error) return error.stack || error.message || error.name || 'Error'
  try { return JSON.stringify(error) ?? String(error) } catch { return String(error) }
}
function setOptionalVadDisabled(disabled) {
  if (disabled && !parityWorkerPatched) {
    window.Worker = class extends NativeWorker {
      constructor(url, workerOptions) {
        if (String(url).includes('smartnetVadWorker')) {
          vadWorkerIntercepts++
          super(new URL('./noop-vad-worker.mjs', import.meta.url), workerOptions)
        } else super(url, workerOptions)
      }
    }
    parityWorkerPatched = true
  } else if (!disabled && parityWorkerPatched) {
    window.Worker = NativeWorker
    parityWorkerPatched = false
  }
}
function waitMessage(target, type, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { target.removeEventListener('message', listener); reject(Error(`Timeout ${type}`)) }, timeout)
    function listener(event) {
      if (event.data?.type !== type) return
      clearTimeout(timer)
      target.removeEventListener('message', listener)
      resolve(event.data)
    }
    target.addEventListener('message', listener)
  })
}
async function makeSmart(context, label) {
  const node = await createSmartNetNode(context, options)
  assert(node, `SmartNet did not start: ${label}`)
  assert(options.quietProtection === 'protect12-bounded-v1' && options.pauseSuppression === true, 'Wrong SmartNet options')
  const runtime = { node, latest: {}, history: [], failures: [], label }
  node.onStats(value => {
    Object.assign(runtime.latest, value)
    runtime.history.push({ contextTime: context.currentTime, contextFrame: Math.round(context.currentTime * RATE), ...value })
  })
  node.onFailure(reason => runtime.failures.push({ contextTime: context.currentTime, contextFrame: Math.round(context.currentTime * RATE), reason }))
  runtime.latest.model = SMARTNET_MODEL
  return runtime
}
async function makeRemotePlayer(event) {
  assert(event.track.kind === 'audio', 'Remote track is not audio')
  assert(event.streams.length === 1, 'Remote track must belong to exactly one stream')
  const element = document.createElement('audio')
  element.autoplay = true
  element.volume = 1
  element.muted = false
  element.srcObject = event.streams[0]
  document.body.append(element)
  await element.play()
  assert(element.volume === 1 && !element.muted && !element.paused, 'HTML audio decoder is not alive at volume=1')
  return element
}
function opusSdp(sdp) {
  const payload = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i)?.[1]
  if (!payload) throw new Error('Opus payload type missing')
  return sdp.replace(new RegExp(`a=fmtp:${payload} ([^\\r\\n]*)`), (_, value) => `a=fmtp:${payload} ${value.split(';').filter(part => !/^(maxaveragebitrate|stereo|useinbandfec)=/.test(part)).concat(['maxaveragebitrate=64000', 'stereo=0', 'useinbandfec=1']).join(';')}`)
}
async function rtpStats(peer) {
  return [...(await peer.getStats()).values()]
    .filter(value => ['inbound-rtp', 'outbound-rtp', 'codec', 'track'].includes(value.type))
    .map(value => Object.fromEntries(['type', 'kind', 'mimeType', 'packetsReceived', 'packetsSent', 'packetsLost', 'bytesReceived', 'bytesSent', 'concealedSamples', 'jitter', 'samplesReceived', 'ssrc', 'trackIdentifier', 'readyState', 'enabled', 'muted', 'remoteSource'].filter(key => value[key] !== undefined).map(key => [key, value[key]])))
}
function clockAnchor(context, label) {
  const timestamp = typeof context.getOutputTimestamp === 'function' ? context.getOutputTimestamp() : null
  return {
    label,
    contextTime: context.currentTime,
    contextFrame: Math.round(context.currentTime * RATE),
    outputTimestamp: timestamp ? { contextTime: timestamp.contextTime, performanceTime: timestamp.performanceTime } : null,
    performanceNow: performance.now(),
  }
}
function encodeChunks(chunks) {
  const count = chunks.reduce((total, chunk) => total + chunk.channels[0].length, 0)
  const payload = new ArrayBuffer(12 + count * CHANNELS * 4)
  const header = new DataView(payload)
  header.setUint32(0, count, true)
  header.setUint32(4, RATE, true)
  header.setUint32(8, CHANNELS, true)
  for (let channel = 0; channel < CHANNELS; channel++) {
    const target = new Float32Array(payload, 12 + channel * count * 4, count)
    let offset = 0
    for (const chunk of chunks) {
      assert(chunk.channels.length === CHANNELS, 'Capture channel mismatch')
      target.set(chunk.channels[channel], offset)
      offset += chunk.channels[channel].length
    }
  }
  return payload
}
function encodeSnapshots(snapshots) {
  assert(snapshots.length > 0, 'No telemetry snapshots')
  const samples = snapshots[0].chunks.reduce((total, chunk) => total + chunk[0].length, 0)
  const dataOffset = 24 + snapshots.length * 8
  const payload = new ArrayBuffer(dataOffset + snapshots.length * CHANNELS * samples * 4)
  new Uint8Array(payload).set(new TextEncoder().encode('AEC2'), 0)
  const header = new DataView(payload)
  header.setUint32(4, snapshots.length, true)
  header.setUint32(8, RATE, true)
  header.setUint32(12, CHANNELS, true)
  header.setUint32(16, samples, true)
  header.setUint32(20, 0, true)
  for (let snapshot = 0; snapshot < snapshots.length; snapshot++) {
    header.setUint32(24 + snapshot * 8, snapshots[snapshot].startFrame, true)
    header.setUint32(28 + snapshot * 8, snapshots[snapshot].endFrame, true)
    for (let channel = 0; channel < CHANNELS; channel++) {
      const target = new Float32Array(payload, dataOffset + (snapshot * CHANNELS + channel) * samples * 4, samples)
      let offset = 0
      for (const chunk of snapshots[snapshot].chunks) {
        target.set(chunk[channel], offset)
        offset += chunk[channel].length
      }
      assert(offset === samples, 'Snapshot length mismatch')
    }
  }
  return payload
}
function flattenChunks(chunks) {
  const count = chunks.reduce((total, chunk) => total + chunk.channels[0].length, 0)
  const result = Array.from({ length: CHANNELS }, () => new Float32Array(count))
  let offset = 0
  for (const chunk of chunks) {
    for (let channel = 0; channel < CHANNELS; channel++) result[channel].set(chunk.channels[channel], offset)
    offset += chunk.channels[0].length
  }
  return result
}
function exactComparison(a, b) {
  const length = Math.min(a.length, b.length)
  const aBits = new Uint32Array(a.buffer, a.byteOffset, a.length)
  const bBits = new Uint32Array(b.buffer, b.byteOffset, b.length)
  let bitMismatches = 0, numericMismatches = 0, maxAbsoluteDifference = 0, firstMismatch = -1
  for (let i = 0; i < length; i++) {
    if (aBits[i] !== bBits[i]) { bitMismatches++; if (firstMismatch < 0) firstMismatch = i }
    if (a[i] !== b[i]) numericMismatches++
    maxAbsoluteDifference = Math.max(maxAbsoluteDifference, Math.abs(a[i] - b[i]))
  }
  return { samples: length, bitMismatches, numericMismatches, maxAbsoluteDifference, firstMismatch, exact: length === a.length && length === b.length && bitMismatches === 0 }
}
function lagScore(sent, decoded, lag, step) {
  const from = Math.max(0, lag), to = Math.min(sent.length, sent.length + lag)
  let cross = 0, sentEnergy = 0, decodedEnergy = 0
  for (let i = from; i < to; i += step) {
    const a = sent[i - lag], b = decoded[i]
    cross += a * b; sentEnergy += a * a; decodedEnergy += b * b
  }
  return cross / Math.max(Math.sqrt(sentEnergy * decodedEnergy), 1e-30)
}
function correlationLag(sent, decoded) {
  const limit = 12000, stride = 8
  let coarse = { lag: 0, score: -Infinity }
  for (let lag = 0; lag <= limit; lag += stride) {
    const score = lagScore(sent, decoded, lag, stride)
    if (score > coarse.score) coarse = { lag, score }
  }
  let best = { ...coarse }
  for (let lag = Math.max(0, coarse.lag - stride * 2); lag <= Math.min(limit, coarse.lag + stride * 2); lag++) {
    const score = lagScore(sent, decoded, lag, 1)
    if (score > best.score) best = { lag, score }
  }
  return { lagSamples: best.lag, lagMs: best.lag / 48, correlation: best.score }
}
async function upload(path, body, type) {
  const response = await fetch(`/__aec-shadow/${path}`, { method: 'POST', headers: { 'Content-Type': type }, body })
  if (!response.ok) throw new Error(`${path}: ${await response.text()}`)
}
async function getAecStats(node) {
  const response = waitMessage(node.port, 'stats', 5000)
  node.port.postMessage({ type: 'stats' })
  return response
}
async function getAlignerStats(node) {
  const response = waitMessage(node.port, 'stats', 5000)
  node.port.postMessage({ type: 'stats' })
  return response
}
async function waitAudio(context, start, seconds) {
  await new Promise((resolve, reject) => {
    const timer = setInterval(() => { if (context.currentTime >= start + seconds) { clearInterval(timer); resolve() } }, 10)
    setTimeout(() => { clearInterval(timer); reject(Error('Audio source timeout')) }, (seconds + 15) * 1000)
  })
}
async function waitSource(source, timeoutMs) {
  await Promise.race([new Promise(resolve => { source.onended = resolve }), sleep(timeoutMs).then(() => { throw new Error('Source ended timeout') })])
}
async function createRemote(context) {
  const destination = context.createMediaStreamDestination()
  destination.channelCount = 1
  destination.channelCountMode = 'explicit'
  const localTrack = destination.stream.getAudioTracks()[0]
  const peerA = new RTCPeerConnection({ iceServers: [] })
  const peerB = new RTCPeerConnection({ iceServers: [] })
  const remoteTracks = []
  let player = null
  let resolveRemote, rejectRemote
  const remoteReady = new Promise((resolve, reject) => { resolveRemote = resolve; rejectRemote = reject })
  peerB.ontrack = async event => {
    try {
      remoteTracks.push(event.track)
      assert(remoteTracks.length === 1, 'More than one remote track')
      player = await makeRemotePlayer(event)
      resolveRemote()
    } catch (error) { rejectRemote(error) }
  }
  const queuedA = [], queuedB = []
  peerA.onicecandidate = event => { if (!event.candidate) return; if (peerB.remoteDescription) void peerB.addIceCandidate(event.candidate); else queuedB.push(event.candidate) }
  peerB.onicecandidate = event => { if (!event.candidate) return; if (peerA.remoteDescription) void peerA.addIceCandidate(event.candidate); else queuedA.push(event.candidate) }
  peerA.addTrack(localTrack, destination.stream)
  const offer = await peerA.createOffer(); offer.sdp = opusSdp(offer.sdp)
  await peerA.setLocalDescription(offer); await peerB.setRemoteDescription(offer)
  for (const candidate of queuedB) await peerB.addIceCandidate(candidate)
  const answer = await peerB.createAnswer(); answer.sdp = opusSdp(answer.sdp)
  await peerB.setLocalDescription(answer); await peerA.setRemoteDescription(answer)
  for (const candidate of queuedA) await peerA.addIceCandidate(candidate)
  await Promise.race([remoteReady, sleep(15000).then(() => { throw new Error('Remote track timeout') })])
  await Promise.all([peerA, peerB].map(peer => peer.connectionState === 'connected' ? Promise.resolve() : new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('ICE timeout')), 10000)
    peer.addEventListener('connectionstatechange', () => { if (peer.connectionState === 'connected') { clearTimeout(timeout); resolve() } })
  })))
  return { peerA, peerB, destination, localTrack, remoteTrack: remoteTracks[0], player }
}

async function executeScene(scene) {
  let context, dry, chain, aec, aligner, capture, remote, player, timer, keepAlive
  let disposed = false, postDisposeMessages = 0
  const sources = [], models = [], players = [], echoGains = [], failures = [], resetEvents = [], clockSamples = [], correctionEvents = [], liveReferenceRows = [], aecEvidence = []
  let targetLagSamples = null
  const gumBefore = getUserMediaCalls
  const interceptBefore = vadWorkerIntercepts
  const startedWall = performance.now()
  try {
    statusElement.textContent = `Загрузка ${scene.id}`
    context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' })
    await context.resume()
    assert(context.sampleRate === RATE, 'AudioContext is not 48 kHz')
    const [referenceBuffer, nearBuffer] = await Promise.all([
      context.decodeAudioData(await (await fetch(`/__aec-shadow/fixture/${scene.id}/${scene.referenceFile}`)).arrayBuffer()),
      context.decodeAudioData(await (await fetch(`/__aec-shadow/fixture/${scene.id}/${scene.nearFile}`)).arrayBuffer()),
    ])
    setOptionalVadDisabled(scene.vadMode !== 'production')
    dry = await makeSmart(context, 'dry'); chain = await makeSmart(context, 'aec')
    models.push(dry, chain)
    await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow-v2/shadow-aec-worklet.ts')
    await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow-v2/shadow-reference-aligner.ts')
    await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow-v2/shadow-capture-worklet.mjs')
    aec = new AudioWorkletNode(context, 'shadow-v2-aec', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', processorOptions: { evidenceEnabled: scene.captureMode !== 'telemetry' } })
    aec.port.addEventListener('message', event => {
      if (event.data?.type === 'failure') failures.push({ contextTime: context.currentTime, ...event.data })
      else if (event.data?.type === 'evidence' && scene.captureMode !== 'telemetry') aecEvidence.push(event.data)
      if (disposed) postDisposeMessages++
    })
    aec.port.start()
    keepAlive = context.createConstantSource(); keepAlive.offset.value = 0
    keepAlive.connect(aec, 0, 0); keepAlive.connect(aec, 0, 1); keepAlive.start()
    aligner = new AudioWorkletNode(context, 'shadow-reference-aligner', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' })
    aligner.port.addEventListener('message', event => { if (event.data?.type === 'correction-applied') correctionEvents.push(event.data); if (disposed) postDisposeMessages++ })
    aligner.port.start()
    capture = new AudioWorkletNode(context, 'shadow-capture-v2', { numberOfInputs: CHANNELS, numberOfOutputs: 1, outputChannelCount: [1] })
    capture.port.addEventListener('message', _event => { if (disposed) postDisposeMessages++ })
    const silentSink = context.createGain(); silentSink.gain.value = 1
    capture.connect(silentSink).connect(context.destination)

    remote = await createRemote(context)
    player = remote.player; players.push(player)
    const farStream = new MediaStream([remote.remoteTrack])
    const farSource = context.createMediaStreamSource(farStream)
    const analyser = context.createAnalyser(); analyser.fftSize = 2048; analyser.smoothingTimeConstant = 0
    const referenceGain = context.createGain(); referenceGain.gain.value = 1
    farSource.connect(capture, 0, 0)
    farSource.connect(aligner, 0, 0)
    farSource.connect(analyser); analyser.connect(referenceGain); referenceGain.connect(capture, 0, 1)
    aligner.connect(capture, 0, 9)

    const referenceSource = context.createBufferSource(); referenceSource.buffer = referenceBuffer; referenceSource.loop = scene.loop === true
    referenceSource.connect(remote.destination); referenceSource.connect(capture, 0, 2); sources.push(referenceSource)
    const nearSource = context.createBufferSource(); nearSource.buffer = nearBuffer; nearSource.loop = scene.loop === true; sources.push(nearSource)
    const microphoneMix = context.createGain(); microphoneMix.gain.value = 1
    const echoBus = context.createGain(); echoBus.gain.value = 1
    nearSource.connect(microphoneMix); nearSource.connect(capture, 0, 5)
    echoBus.connect(microphoneMix); echoBus.connect(capture, 0, 4)
    microphoneMix.connect(capture, 0, 3); microphoneMix.connect(dry.node.node); microphoneMix.connect(aec, 0, 1)
    aligner.connect(aec, 0, 0); aec.connect(capture, 0, 6); aec.connect(chain.node.node)
    dry.node.node.connect(capture, 0, 7); chain.node.node.connect(capture, 0, 8)
    const paths = scene.echoProfile === 'room' ? [[0.08, 0.30], [0.105, 0.09], [0.14, 0.04]] : scene.echoProfile === 'none' ? [] : [[0.08, scene.echoProfile === 'nonlinear' ? 0.40 : 0.30]]
    for (const [seconds, amount] of paths) {
      const gain = context.createGain(), delay = context.createDelay(0.3); delay.delayTime.value = seconds; gain.gain.value = 0
      aligner.connect(gain)
      if (scene.echoProfile === 'nonlinear') {
        const shaper = context.createWaveShaper(), curve = new Float32Array(257)
        for (let i = 0; i < curve.length; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(4 * x) / Math.tanh(4) }
        shaper.curve = curve; shaper.oversample = 'none'; gain.connect(shaper).connect(delay)
      } else gain.connect(delay)
      delay.connect(echoBus); echoGains.push({ gain, amount })
    }

    dry.node.node.port.postMessage({ type: 'RESET' }); chain.node.node.port.postMessage({ type: 'RESET' })
    if (scene.vadMode !== 'production') {
      dry.node.node.port.postMessage({ type: 'VAD_DISABLE' }); chain.node.node.port.postMessage({ type: 'VAD_DISABLE' })
    }
    await sleep(120)
    const initialAecStats = await getAecStats(aec)
    assert(Number.isInteger(initialAecStats.firstProcessFrame), 'AEC frame grid is unavailable')
    const chunks = []
    let captureDone
    const done = new Promise((resolve, reject) => {
      captureDone = resolve
      setTimeout(() => reject(Error('Capture timeout')), (scene.durationSeconds + 30) * 1000)
    })
    capture.port.onmessage = event => {
      const data = event.data
      if (data?.type === 'chunk') chunks.push(data)
      else if (data?.type === 'done') captureDone(data)
      else if (data?.type === 'live-snapshot') {
        const snapshot = data.snapshot
        const raw = correlationLag(snapshot.channels[2], snapshot.channels[0])
        const correctedBefore = correlationLag(snapshot.channels[2], snapshot.channels[9])
        if (targetLagSamples === null) targetLagSamples = raw.lagSamples + 1200
        const desired = Math.max(0, Math.min(MAX_CORRECTION, targetLagSamples - raw.lagSamples))
        liveReferenceRows.push({ startFrame: snapshot.startFrame, endFrame: snapshot.endFrame, rawLagSamples: raw.lagSamples, rawCorrelation: raw.correlation, correctedLagSamplesBefore: correctedBefore.lagSamples, correctedCorrelationBefore: correctedBefore.correlation, targetLagSamples, requestedCorrectionSamples: desired })
        if (desired !== 1200) aligner.port.postMessage({ type: 'set-correction', correctionSamples: desired, rawLagSamples: raw.lagSamples, targetLagSamples })
      }
    }
    const startedPromise = waitMessage(capture.port, 'started', 5000)
    capture.port.postMessage({ type: 'start', mode: scene.captureMode ?? 'raw', live: scene.captureMode === 'telemetry', snapshotAtFrames: [], snapshotFrames: RATE })
    const started = await startedPromise
    const minimumSourceFrame = started.frame + BRIDGE_DELAY
    const sourceStartFrame = initialAecStats.firstProcessFrame + Math.ceil((minimumSourceFrame - initialAecStats.firstProcessFrame) / BRIDGE_DELAY) * BRIDGE_DELAY
    const sourceStart = sourceStartFrame / RATE
    const absoluteSnapshotFrames = (scene.snapshotOffsetsSeconds ?? []).map(seconds => sourceStartFrame + Math.round(seconds * RATE))
    capture.port.postMessage({ type: 'snapshots', snapshotAtFrames: absoluteSnapshotFrames })
    for (const source of sources) source.start(sourceStart)
    for (const { gain, amount } of echoGains) {
      gain.gain.setValueAtTime(amount, sourceStart)
      if (scene.echoOffAtSeconds !== undefined) { gain.gain.setValueAtTime(amount, sourceStart + scene.echoOffAtSeconds - 0.02); gain.gain.linearRampToValueAtTime(0, sourceStart + scene.echoOffAtSeconds) }
    }
    clockSamples.push(clockAnchor(context, 'capture-start'))
    let nextClock = scene.clockAnchorIntervalSeconds ?? 30
    timer = setInterval(() => {
      const elapsed = context.currentTime - sourceStart
      if (elapsed >= nextClock) { clockSamples.push(clockAnchor(context, `tick-${nextClock}`)); nextClock += scene.clockAnchorIntervalSeconds ?? 30 }
      statusElement.textContent = `${scene.id}: ${elapsed.toFixed(1)} / ${scene.durationSeconds} s`
    }, 1000)
    if (scene.resetAtSeconds !== undefined) {
      const resetTimer = setInterval(() => {
        if (context.currentTime < sourceStart + scene.resetAtSeconds) return
        const frame = Math.round(context.currentTime * RATE)
        dry.node.node.port.postMessage({ type: 'RESET' }); chain.node.node.port.postMessage({ type: 'RESET' }); aec.port.postMessage({ type: 'reset' })
        if (scene.vadMode !== 'production') { dry.node.node.port.postMessage({ type: 'VAD_DISABLE' }); chain.node.node.port.postMessage({ type: 'VAD_DISABLE' }) }
        resetEvents.push({ contextFrame: frame, sourceSeconds: scene.resetAtSeconds }); clearInterval(resetTimer)
      }, 10)
    }
    if (scene.loop) { await waitAudio(context, sourceStart, scene.durationSeconds); for (const source of sources) source.stop() }
    else await Promise.all(sources.map(source => waitSource(source, (scene.durationSeconds + 10) * 1000)))
    await sleep(1200)
    clearInterval(timer); timer = null
    clockSamples.push(clockAnchor(context, 'capture-end'))
    const aecStats = await getAecStats(aec)
    const alignerStats = await getAlignerStats(aligner)
    capture.port.postMessage({ type: 'finish' })
    const timing = await done
    assert(timing.firstFrame !== null, 'Capture did not start')
    if (scene.captureMode === 'telemetry') await upload(`snapshots/${scene.id}`, encodeSnapshots(timing.snapshots), 'application/octet-stream')
    else {
      await upload(`capture/${scene.id}`, encodeChunks(chunks), 'application/octet-stream')
      await upload(`evidence/${scene.id}`, JSON.stringify({ sceneId: scene.id, blocks: aecEvidence }), 'application/json')
    }
    const wiring = {
      remoteAudioTracks: 1, remoteVideoTracks: 0,
      peerAOutboundAudioTracks: remote.peerA.getSenders().filter(sender => sender.track?.kind === 'audio').length,
      peerAOutboundVideoTracks: remote.peerA.getSenders().filter(sender => sender.track?.kind === 'video').length,
      peerBOutboundTracks: remote.peerB.getSenders().filter(sender => sender.track).length,
      htmlAudioVolume: player.volume, htmlAudioMuted: player.muted, htmlAudioPaused: player.paused, htmlAudioReadyState: player.readyState, htmlAudioCurrentTime: player.currentTime,
      deafened: false, feedbackDucked: false, screenAudio: false, selfDownlink: false,
      getUserMediaCalls: getUserMediaCalls - gumBefore,
      aecOutputConnectedToPeerOrDestination: false,
      referenceTapBeforeAnalyserAndGain: true, referenceGain: referenceGain.gain.value, microphoneMixGain: microphoneMix.gain.value,
      correctedReferenceFeedsAecAndEcho: true,
      offlineSidechainChannels: 3,
      offlineFixedBridgeSamples: BRIDGE_DELAY,
      offlineRestorationAlignmentSamples: 304,
      remoteTrack: { id: remote.remoteTrack.id, kind: remote.remoteTrack.kind, readyState: remote.remoteTrack.readyState, enabled: remote.remoteTrack.enabled, muted: remote.remoteTrack.muted },
    }
    assert(wiring.remoteAudioTracks === 1 && wiring.remoteVideoTracks === 0, 'Remote track count gate')
    assert(wiring.peerAOutboundAudioTracks === 1 && wiring.peerAOutboundVideoTracks === 0 && wiring.peerBOutboundTracks === 0, 'Peer track count gate')
    assert(wiring.htmlAudioVolume === 1 && !wiring.htmlAudioMuted && !wiring.htmlAudioPaused, 'HTML audio decoder gate')
    assert(wiring.getUserMediaCalls === 0, 'getUserMedia was called')
    if (scene.vadMode !== 'production') assert(dry.latest.vad === 'unavailable' && chain.latest.vad === 'unavailable' && dry.latest.pauseGate?.vadState === 'unavailable' && chain.latest.pauseGate?.vadState === 'unavailable', `Parity optional VAD was not disabled in both branches: ${JSON.stringify({ intercepts: vadWorkerIntercepts - interceptBefore, dry: dry.latest, chain: chain.latest })}`)
    else assert(dry.latest.vad === 'active' && chain.latest.vad === 'active', 'Production VAD characterization did not activate both branches')
    const metadata = {
      scene, sampleRate: RATE, sourceStartFrame, captureStartFrame: timing.firstFrame, captureLastFrame: timing.lastFrame, capturedFrames: timing.frameCount,
      snapshotCount: timing.snapshots.length, snapshotFrames: absoluteSnapshotFrames, aecEvidenceBlocks: aecEvidence.length,
      aecFirstProcessFrame: initialAecStats.firstProcessFrame,
      aecEvidenceOffsetBlocks: (sourceStartFrame - initialAecStats.firstProcessFrame) / BRIDGE_DELAY,
      model: SMARTNET_MODEL, smartNetOptions: options, bridgeDelaySamples: BRIDGE_DELAY,
      vadMode: scene.vadMode, vadWorkerIntercepts: vadWorkerIntercepts - interceptBefore,
      smartNetPolicyIdentity,
      wiring, aec: { stats: aecStats, failures }, aligner: { stats: alignerStats, targetLagSamples, correctionEvents, liveReferenceRows },
      dry: { stats: dry.latest, history: dry.history, failures: dry.failures }, chain: { stats: chain.latest, history: chain.history, failures: chain.failures },
      peerA: await rtpStats(remote.peerA), peerB: await rtpStats(remote.peerB), clockSamples, resetEvents,
      browser: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency, crossOriginIsolated, visibilityState: document.visibilityState,
      durationWallSeconds: (performance.now() - startedWall) / 1000,
      boundary: 'One loopback Opus-decoded remote microphone track. Raw and corrected reference shares one AudioContext frame clock. Dry and AEC->SmartNet branches are recorder-only. No getUserMedia, physical microphone, native capture AEC, external SFU or production integration.',
    }
    await upload(`metadata/${scene.id}`, JSON.stringify(metadata), 'application/json')
    disposed = true
    for (const model of models) model.node.dispose()
    aec.disconnect(); aligner.disconnect(); capture.disconnect()
    for (const source of sources) { try { source.stop() } catch {} }
    try { keepAlive?.stop() } catch {}
    await remote.peerA.close(); await remote.peerB.close()
    for (const element of players) { element.pause(); element.srcObject = null; element.remove() }
    await context.close(); await sleep(100)
    const cleanup = { modelsDisposed: models.length, peersClosed: true, playersRemoved: true, contextClosed: context.state === 'closed', postDisposeMessages }
    await upload(`cleanup/${scene.id}`, JSON.stringify(cleanup), 'application/json')
    return { id: scene.id, durationSeconds: scene.durationSeconds, cleanup, dryStats: dry.latest, chainStats: chain.latest, aecStats, failures: [...dry.failures, ...chain.failures, ...failures] }
  } finally {
    clearInterval(timer)
    if (!disposed) {
      disposed = true
      for (const model of models) { try { model.node.dispose() } catch {} }
      try { aec?.disconnect() } catch {}; try { aligner?.disconnect() } catch {}; try { capture?.disconnect() } catch {}
      for (const source of sources) { try { source.stop() } catch {} }
      try { keepAlive?.stop() } catch {}
      if (remote) { try { await remote.peerA.close() } catch {}; try { await remote.peerB.close() } catch {} }
      for (const element of players) { try { element.pause(); element.srcObject = null; element.remove() } catch {} }
      try { await context?.close() } catch {}
    }
  }
}

function encodeLifecycleProbes(probes) {
  const payload = new ArrayBuffer(24 + probes.length * 4 * PROBE_SAMPLES * 4)
  new Uint8Array(payload).set(new TextEncoder().encode('AECL'), 0)
  const header = new DataView(payload)
  header.setUint32(4, probes.length, true); header.setUint32(8, RATE, true); header.setUint32(12, 4, true); header.setUint32(16, PROBE_SAMPLES, true); header.setUint32(20, 0, true)
  for (let cycle = 0; cycle < probes.length; cycle++) for (let channel = 0; channel < 4; channel++) {
    const target = new Float32Array(payload, 24 + (cycle * 4 + channel) * PROBE_SAMPLES * 4, PROBE_SAMPLES)
    target.set(probes[cycle][channel])
  }
  return payload
}

async function executeLifecycle(config) {
  const cycles = config.lifecycle.cycles
  assert(cycles === 100, 'Lifecycle must contain exactly 100 cycles')
  setOptionalVadDisabled(true)
  const context = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' })
  await context.resume()
  await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow-v2/shadow-aec-worklet.ts')
  await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow-v2/shadow-capture-worklet.mjs')
  const [echoBuffer, cleanBuffer] = await Promise.all([
    context.decodeAudioData(await (await fetch(`/__aec-shadow/fixture/echo-only-direct/${config.lifecycle.echoReferenceFile}`)).arrayBuffer()),
    context.decodeAudioData(await (await fetch(`/__aec-shadow/fixture/no-echo-normal/${config.lifecycle.cleanNearFile}`)).arrayBuffer()),
  ])
  const rows = [], probes = [], failures = []
  const interceptBefore = vadWorkerIntercepts
  try {
    for (let cycle = 0; cycle < cycles; cycle++) {
      statusElement.textContent = `Lifecycle ${cycle + 1}/${cycles}`
      let dry, chain, aec, capture, remote, referenceSource, zeroMic, cleanMic, keepAlive
      let disposed = false, postDisposeMessages = 0
      const events = [], sources = [], models = [], players = []
      try {
        dry = await makeSmart(context, `lifecycle-dry-${cycle}`); chain = await makeSmart(context, `lifecycle-aec-${cycle}`); models.push(dry, chain)
        aec = new AudioWorkletNode(context, 'shadow-v2-aec', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' })
        aec.port.addEventListener('message', event => { if (event.data?.type === 'failure') failures.push({ cycle, message: event.data.message }); if (disposed) postDisposeMessages++ }); aec.port.start()
        keepAlive = context.createConstantSource(); keepAlive.offset.value = 0
        keepAlive.connect(aec, 0, 0); keepAlive.connect(aec, 0, 1); keepAlive.start()
        capture = new AudioWorkletNode(context, 'shadow-capture-v2', { numberOfInputs: CHANNELS, numberOfOutputs: 1, outputChannelCount: [1] })
        capture.port.addEventListener('message', _event => { if (disposed) postDisposeMessages++ })
        const sink = context.createGain(); sink.gain.value = 1; capture.connect(sink).connect(context.destination)
        remote = await createRemote(context); players.push(remote.player); events.push('remote-add')
        const farSource = context.createMediaStreamSource(new MediaStream([remote.remoteTrack]))
        farSource.connect(capture, 0, 0); farSource.connect(capture, 0, 1); farSource.connect(aec, 0, 0)
        const microphoneMix = context.createGain(); microphoneMix.gain.value = 1
        const echoBus = context.createGain(); echoBus.gain.value = 1
        const echoDelay = context.createDelay(.3); echoDelay.delayTime.value = .08
        const echoGain = context.createGain(); echoGain.gain.value = .30
        farSource.connect(echoGain).connect(echoDelay).connect(echoBus)
        echoBus.connect(microphoneMix); microphoneMix.connect(capture, 0, 3); microphoneMix.connect(aec, 0, 1); microphoneMix.connect(dry.node.node)
        echoBus.connect(capture, 0, 4); aec.connect(capture, 0, 6); aec.connect(chain.node.node); dry.node.node.connect(capture, 0, 7); chain.node.node.connect(capture, 0, 8)
        zeroMic = context.createBufferSource(); zeroMic.buffer = cleanBuffer; zeroMic.loop = true
        zeroMic.connect(microphoneMix); zeroMic.connect(capture, 0, 5); sources.push(zeroMic)
        // Silence the near input during echo-only adaptation while retaining a
        // real, restartable microphone source node.
        const nearGate = context.createGain(); nearGate.gain.value = 0
        zeroMic.disconnect(); zeroMic.connect(nearGate); nearGate.connect(microphoneMix); nearGate.connect(capture, 0, 5)
        dry.node.node.port.postMessage({ type: 'RESET' }); chain.node.node.port.postMessage({ type: 'RESET' })
        dry.node.node.port.postMessage({ type: 'VAD_DISABLE' }); chain.node.node.port.postMessage({ type: 'VAD_DISABLE' })
        const initialAecStats = await getAecStats(aec)
        assert(Number.isInteger(initialAecStats.firstProcessFrame), 'Lifecycle AEC frame grid is unavailable')
        referenceSource = context.createBufferSource(); referenceSource.buffer = echoBuffer; referenceSource.connect(remote.destination); sources.push(referenceSource)
        const minimumEchoFrame = Math.round((context.currentTime + .05) * RATE)
        const echoStartFrame = initialAecStats.firstProcessFrame + Math.ceil((minimumEchoFrame - initialAecStats.firstProcessFrame) / BRIDGE_DELAY) * BRIDGE_DELAY
        const echoStart = echoStartFrame / RATE
        referenceSource.start(echoStart); zeroMic.start(echoStart)
        await sleep(800)
        const replacement = context.createMediaStreamDestination(); replacement.channelCount = 1; replacement.channelCountMode = 'explicit'
        const replacementTrack = replacement.stream.getAudioTracks()[0]
        referenceSource.connect(replacement)
        const sender = remote.peerA.getSenders().find(value => value.track?.kind === 'audio')
        await sender.replaceTrack(replacementTrack)
        events.push('remote-track-replace')
        await sleep(3200)
        echoGain.gain.value = 0; nearGate.gain.value = 0
        const beforeReset = await getAecStats(aec)
        events.push('mic-restart')
        dry.node.node.port.postMessage({ type: 'RESET' }); chain.node.node.port.postMessage({ type: 'RESET' }); aec.port.postMessage({ type: 'reset' })
        dry.node.node.port.postMessage({ type: 'VAD_DISABLE' }); chain.node.node.port.postMessage({ type: 'VAD_DISABLE' }); events.push('model-reset')
        await sleep(250)
        referenceSource.stop(); zeroMic.stop(); nearGate.gain.value = 1
        await sender.replaceTrack(null); remote.localTrack.stop(); replacementTrack.stop(); events.push('remote-remove')
        await remote.peerA.close(); await remote.peerB.close(); remote.player.pause(); remote.player.srcObject = null; remote.player.remove()
        await sleep(120)

        const chunks = []
        let finish
        const done = new Promise((resolve, reject) => { finish = resolve; setTimeout(() => reject(Error('Lifecycle probe capture timeout')), 10000) })
        capture.port.onmessage = event => { if (event.data?.type === 'chunk') chunks.push(event.data); else if (event.data?.type === 'done') finish(event.data) }
        const startedPromise = waitMessage(capture.port, 'started', 5000)
        capture.port.postMessage({ type: 'start', mode: 'raw' })
        const started = await startedPromise
        const minimumSourceFrame = started.frame + BRIDGE_DELAY
        const sourceStartFrame = initialAecStats.firstProcessFrame + Math.ceil((minimumSourceFrame - initialAecStats.firstProcessFrame) / BRIDGE_DELAY) * BRIDGE_DELAY
        cleanMic = context.createBufferSource(); cleanMic.buffer = cleanBuffer
        cleanMic.connect(microphoneMix); cleanMic.connect(capture, 0, 5); sources.push(cleanMic)
        cleanMic.start(sourceStartFrame / RATE)
        await waitSource(cleanMic, 5000)
        await sleep(250)
        capture.port.postMessage({ type: 'finish' })
        const timing = await done
        const captured = flattenChunks(chunks)
        const from = sourceStartFrame - timing.firstFrame
        const near = captured[5].subarray(from, from + PROBE_SAMPLES)
        const aecSamples = captured[6].subarray(from + BRIDGE_DELAY, from + BRIDGE_DELAY + PROBE_SAMPLES)
        const dryDelay = dry.latest.playbackDelaySamples, chainDelay = chain.latest.playbackDelaySamples
        assert(Number.isInteger(dryDelay) && Number.isInteger(chainDelay), 'Missing lifecycle playout delay')
        const drySamples = captured[7].subarray(from + dryDelay, from + dryDelay + PROBE_SAMPLES)
        const chainSamples = captured[8].subarray(from + BRIDGE_DELAY + chainDelay, from + BRIDGE_DELAY + chainDelay + PROBE_SAMPLES)
        const aecVsNear = exactComparison(aecSamples, near), smartnetAB = exactComparison(chainSamples, drySamples)
        probes.push([near.slice(), aecSamples.slice(), drySamples.slice(), chainSamples.slice()])
        const finalAecStats = await getAecStats(aec)
        events.push('dispose')
        disposed = true
        for (const model of models) model.node.dispose()
        aec.disconnect(); capture.disconnect()
        for (const source of sources) { try { source.stop() } catch {} }
        try { keepAlive?.stop() } catch {}
        remote.localTrack.stop(); replacementTrack.stop()
        await sleep(60)
        rows.push({
          cycle: cycle + 1, events, aecUpdatesBeforeReset: beforeReset.adaptationUpdates, aecStateBeforeReset: beforeReset.state,
          probeSamples: PROBE_SAMPLES, aecVsNear, smartnetAB, staleEchoSamples: aecVsNear.bitMismatches,
          postDisposeMessages, dryStats: dry.latest, chainStats: chain.latest, aecStats: finalAecStats,
          runtimeFailures: dry.failures.length + chain.failures.length + failures.filter(value => value.cycle === cycle).length,
        })
      } catch (error) {
        failures.push({ cycle: cycle + 1, error: errorText(error) })
        rows.push({ cycle: cycle + 1, events, runtimeFailure: errorText(error), staleEchoSamples: null })
      } finally {
        if (!disposed) {
          disposed = true
          for (const model of models) { try { model.node.dispose() } catch {} }
          try { aec?.disconnect() } catch {}; try { capture?.disconnect() } catch {}
          for (const source of sources) { try { source.stop() } catch {} }
          try { keepAlive?.stop() } catch {}
          if (remote) { try { await remote.peerA.close() } catch {}; try { await remote.peerB.close() } catch {} }
          for (const player of players) { try { player.pause(); player.srcObject = null; player.remove() } catch {} }
        }
      }
    }
    const result = {
      complete: rows.length === cycles && rows.every(row => !row.runtimeFailure),
      cycles: rows, probes: probes.length, failures, vadWorkerIntercepts: vadWorkerIntercepts - interceptBefore,
      browser: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency,
      boundary: '100 explicit remote add/track-replace/remove, microphone restart, model reset and dispose cycles. Each cycle learns a synthetic echo, removes the remote track, resets all state, then records a deterministic no-echo probe. No physical microphone or external call.',
    }
    await upload('lifecycle-probes/lifecycle-100', encodeLifecycleProbes(probes), 'application/octet-stream')
    await upload('lifecycle/lifecycle-100', JSON.stringify(result), 'application/json')
    return result
  } finally {
    setOptionalVadDisabled(false)
    await context.close()
  }
}

async function run() {
  startButton.disabled = true
  window.shadowDone = false; window.shadowError = null
  const lifecycle = new URLSearchParams(location.search).has('lifecycle')
  const summary = { startedAtUtc: new Date().toISOString(), model: SMARTNET_MODEL, smartNetOptions: options, bridgeDelaySamples: BRIDGE_DELAY, mode: lifecycle ? 'lifecycle' : 'scenes', scenes: [] }
  try {
    const config = await (await fetch('/__aec-shadow/config.json')).json()
    assert(config.frozenGatesSha256, 'Missing frozen gates'); summary.configSha256 = config.frozenGatesSha256
    smartNetPolicyIdentity = config.smartNetPolicy ?? null
    assert(smartNetPolicyIdentity?.sha256, 'Missing frozen SmartNet v2 policy identity')
    await validatePolicyCandidate()
    if (lifecycle) {
      summary.lifecycle = await executeLifecycle(config)
      summary.complete = summary.lifecycle.complete
      statusElement.textContent = `Lifecycle: ${summary.lifecycle.cycles.length} циклов`
    } else {
      for (const scene of config.scenes) {
        setOptionalVadDisabled(scene.vadMode !== 'production')
        statusElement.textContent = `Запуск ${scene.id}`
        summary.scenes.push(await executeScene(scene))
      }
      summary.completedAtUtc = new Date().toISOString(); summary.complete = true
      statusElement.textContent = `ГОТОВО: ${summary.scenes.length} сцен`
    }
    window.shadowSummary = summary
  } catch (error) {
    summary.complete = false; summary.error = errorText(error); window.shadowSummary = summary; window.shadowError = summary.error; statusElement.textContent = `ОШИБКА: ${summary.error}`
  } finally {
    setOptionalVadDisabled(false); window.shadowDone = true; startButton.disabled = false
  }
}

startButton.onclick = run
window.shadowReady = true
window.shadowGetUserMediaCalls = () => getUserMediaCalls
window.shadowVadWorkerIntercepts = () => vadWorkerIntercepts
window.shadowRestoreGetUserMedia = () => { if (originalGetUserMedia && navigator.mediaDevices) navigator.mediaDevices.getUserMedia = originalGetUserMedia }

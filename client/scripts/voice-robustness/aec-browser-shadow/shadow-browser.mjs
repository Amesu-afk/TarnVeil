/* eslint-disable no-useless-catch -- best-effort teardown must continue after a failed close */
import { createSmartNetNode, smartNetOptionsForAudioProcessing, SMARTNET_MODEL } from '/src/lib/audio/smartnet.ts'

const CHANNELS = 9
const RATE = 48000
const BRIDGE_DELAY = 480
const startButton = document.querySelector('#start')
const statusElement = document.querySelector('#status')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const processing = { echoCancellation: false, noiseSuppression: 'smartnet', autoGainControl: false, ownVoiceOnly: false, clickSuppression: false }
const options = smartNetOptionsForAudioProcessing(processing)
let getUserMediaCalls = 0
const originalGetUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
if (navigator.mediaDevices) {
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    configurable: true,
    value: async () => { getUserMediaCalls++; throw new Error('getUserMedia is forbidden in the browser shadow harness') },
  })
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function errorText(error) {
  if (error instanceof Error) return error.stack || error.message || error.name || 'Error'
  if (typeof error === 'string') return error
  try { return JSON.stringify(error) ?? String(error) } catch { return String(error) }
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
    runtime.history.push({ time: context.currentTime, ...value })
  })
  node.onFailure(reason => runtime.failures.push({ time: context.currentTime, reason }))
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
    .map(value => Object.fromEntries([
      'type', 'kind', 'mimeType', 'packetsReceived', 'packetsSent', 'packetsLost', 'bytesReceived',
      'bytesSent', 'concealedSamples', 'jitter', 'samplesReceived', 'ssrc', 'trackIdentifier', 'readyState',
      'enabled', 'muted', 'remoteSource',
    ].filter(key => value[key] !== undefined).map(key => [key, value[key]])))
}

function encodeChunks(chunks, channels = CHANNELS) {
  const count = chunks.reduce((total, chunk) => total + chunk[0].length, 0)
  const payload = new ArrayBuffer(12 + count * channels * 4)
  const header = new DataView(payload)
  header.setUint32(0, count, true)
  header.setUint32(4, RATE, true)
  header.setUint32(8, channels, true)
  for (let channel = 0; channel < channels; channel++) {
    const target = new Float32Array(payload, 12 + channel * count * 4, count)
    let offset = 0
    for (const chunk of chunks) {
      assert(chunk.length === channels, 'Capture channel mismatch')
      target.set(chunk[channel], offset)
      offset += chunk[channel].length
    }
  }
  return payload
}

function encodeSnapshots(snapshots) {
  assert(snapshots.length > 0, 'No telemetry snapshots')
  const samples = snapshots[0].chunks.reduce((total, chunk) => total + chunk[0].length, 0)
  const headerBytes = 24
  const dataOffset = headerBytes + snapshots.length * 4
  const payload = new ArrayBuffer(dataOffset + snapshots.length * CHANNELS * samples * 4)
  const bytes = new Uint8Array(payload)
  bytes.set(new TextEncoder().encode('AEC1'), 0)
  const header = new DataView(payload)
  header.setUint32(4, snapshots.length, true)
  header.setUint32(8, RATE, true)
  header.setUint32(12, CHANNELS, true)
  header.setUint32(16, samples, true)
  header.setUint32(20, 0, true)
  for (let snapshot = 0; snapshot < snapshots.length; snapshot++) {
    header.setUint32(headerBytes + snapshot * 4, snapshots[snapshot].startFrame, true)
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

async function upload(path, body, type) {
  const response = await fetch(`/__aec-shadow/${path}`, { method: 'POST', headers: { 'Content-Type': type }, body })
  if (!response.ok) throw new Error(`${path}: ${await response.text()}`)
}

async function getAecStats(node) {
  const response = waitMessage(node.port, 'stats', 5000)
  node.port.postMessage({ type: 'stats' })
  return Promise.race([
    response,
    sleep(5000).then(() => { throw new Error('AEC stats timeout') }),
  ])
}

async function waitAudio(context, start, seconds) {
  await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (context.currentTime >= start + seconds) { clearInterval(timer); resolve() }
    }, 10)
    setTimeout(() => { clearInterval(timer); reject(Error('Audio source timeout')) }, (seconds + 15) * 1000)
  })
}

async function executeScene(config, scene) {
  let context
  let dry
  let chain
  let aec
  let capture
  let peerA
  let peerB
  let player
  let timer
  let resetTimer
  let disposed = false
  let postDisposeMessages = 0
  const sources = []
  const models = []
  const players = []
  const echoGains = []
  const failures = []
  const resetEvents = []
  const clockSamples = []
  const gumBefore = getUserMediaCalls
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
    dry = await makeSmart(context, 'dry')
    chain = await makeSmart(context, 'aec')
    models.push(dry, chain)
    await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow/shadow-aec-worklet.ts')
    await context.audioWorklet.addModule('/scripts/voice-robustness/aec-browser-shadow/shadow-capture-worklet.mjs')
    aec = new AudioWorkletNode(context, 'shadow-selected-aec', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' })
    aec.port.addEventListener('message', event => {
      if (event.data?.type === 'failure') failures.push({ time: context.currentTime, ...event.data })
      if (disposed) postDisposeMessages++
    })
    aec.port.start()
    capture = new AudioWorkletNode(context, 'shadow-capture', { numberOfInputs: CHANNELS, numberOfOutputs: 1, outputChannelCount: [1] })
    const silentSink = context.createGain()
    silentSink.gain.value = 0
    capture.connect(silentSink).connect(context.destination)

    const farDestination = context.createMediaStreamDestination()
    farDestination.channelCount = 1
    farDestination.channelCountMode = 'explicit'
    const farTrack = farDestination.stream.getAudioTracks()[0]
    assert(farTrack?.kind === 'audio' && farDestination.stream.getAudioTracks().length === 1, 'Far source must contain one audio track')
    peerA = new RTCPeerConnection({ iceServers: [] })
    peerB = new RTCPeerConnection({ iceServers: [] })
    const remoteTracks = []
    let resolveRemote
    let rejectRemote
    const remoteReady = new Promise((resolve, reject) => { resolveRemote = resolve; rejectRemote = reject })
    peerB.ontrack = async event => {
      try {
        remoteTracks.push(event.track)
        assert(remoteTracks.length === 1, 'More than one remote track')
        player = await makeRemotePlayer(event)
        resolveRemote()
      } catch (error) { rejectRemote(error) }
    }
    const queuedA = []
    const queuedB = []
    peerA.onicecandidate = event => {
      if (!event.candidate) return
      if (peerB.remoteDescription) void peerB.addIceCandidate(event.candidate)
      else queuedB.push(event.candidate)
    }
    peerB.onicecandidate = event => {
      if (!event.candidate) return
      if (peerA.remoteDescription) void peerA.addIceCandidate(event.candidate)
      else queuedA.push(event.candidate)
    }
    peerA.addTrack(farTrack, farDestination.stream)
    const offer = await peerA.createOffer()
    offer.sdp = opusSdp(offer.sdp)
    await peerA.setLocalDescription(offer)
    await peerB.setRemoteDescription(offer)
    for (const candidate of queuedB) await peerB.addIceCandidate(candidate)
    const answer = await peerB.createAnswer()
    answer.sdp = opusSdp(answer.sdp)
    await peerB.setLocalDescription(answer)
    await peerA.setRemoteDescription(answer)
    for (const candidate of queuedA) await peerA.addIceCandidate(candidate)
    await Promise.race([remoteReady, sleep(15000).then(() => { throw new Error('Remote track timeout') })])
    await Promise.all([peerA, peerB].map(peer => peer.connectionState === 'connected' ? Promise.resolve() : new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('ICE timeout')), 10000)
      peer.addEventListener('connectionstatechange', () => {
        if (peer.connectionState === 'connected') { clearTimeout(timeout); resolve() }
      })
    })))
    for (const peer of [peerA, peerB]) {
      for (const sender of peer.getSenders()) {
        if (sender.track?.kind !== 'audio') continue
        const parameters = sender.getParameters()
        if (parameters.encodings?.length) {
          parameters.encodings[0].maxBitrate = 64000
          await sender.setParameters(parameters)
        }
      }
    }

    const remoteTrack = remoteTracks[0]
    assert(remoteTrack.readyState === 'live' && remoteTrack.enabled, 'Remote track is not live/enabled')
    const farStream = new MediaStream([remoteTrack])
    const farSource = context.createMediaStreamSource(farStream)
    const analyser = context.createAnalyser()
    analyser.fftSize = 2048
    analyser.smoothingTimeConstant = 0
    const referenceGain = context.createGain()
    referenceGain.gain.value = 1
    farSource.connect(capture, 0, 0)
    farSource.connect(aec, 0, 0)
    farSource.connect(analyser)
    analyser.connect(referenceGain)
    referenceGain.connect(capture, 0, 1)

    const referenceSource = context.createBufferSource()
    referenceSource.buffer = referenceBuffer
    referenceSource.loop = scene.loop === true
    referenceSource.connect(farDestination)
    referenceSource.connect(capture, 0, 2)
    sources.push(referenceSource)
    const nearSource = context.createBufferSource()
    nearSource.buffer = nearBuffer
    nearSource.loop = scene.loop === true
    sources.push(nearSource)

    const microphoneMix = context.createGain()
    microphoneMix.gain.value = 1
    const echoBus = context.createGain()
    echoBus.gain.value = 1
    nearSource.connect(microphoneMix)
    nearSource.connect(capture, 0, 5)
    echoBus.connect(microphoneMix)
    echoBus.connect(capture, 0, 4)
    microphoneMix.connect(capture, 0, 3)
    microphoneMix.connect(dry.node.node)
    microphoneMix.connect(aec, 0, 1)
    aec.connect(capture, 0, 6)
    aec.connect(chain.node.node)
    dry.node.node.connect(capture, 0, 7)
    chain.node.node.connect(capture, 0, 8)

    const paths = scene.echoProfile === 'room'
      ? [[0.08, 0.30], [0.105, 0.09], [0.14, 0.04]]
      : scene.echoProfile === 'none' ? [] : [[0.08, scene.echoProfile === 'nonlinear' ? 0.40 : 0.30]]
    for (const [seconds, amount] of paths) {
      const gain = context.createGain()
      const delay = context.createDelay(0.3)
      delay.delayTime.value = seconds
      gain.gain.value = 0
      farSource.connect(gain)
      if (scene.echoProfile === 'nonlinear') {
        const shaper = context.createWaveShaper()
        const curve = new Float32Array(257)
        for (let i = 0; i < curve.length; i++) {
          const x = i / 128 - 1
          curve[i] = Math.tanh(4 * x) / Math.tanh(4)
        }
        shaper.curve = curve
        shaper.oversample = 'none'
        gain.connect(shaper).connect(delay)
      } else {
        gain.connect(delay)
      }
      delay.connect(echoBus)
      echoGains.push({ gain, amount })
    }

    dry.node.node.port.postMessage({ type: 'RESET' })
    chain.node.node.port.postMessage({ type: 'RESET' })
    aec.port.postMessage({ type: 'reset' })
    await sleep(120)

    const chunks = []
    const captureDone = new Promise((resolve, reject) => {
      capture.port.onmessage = event => {
        if (event.data?.type === 'chunk') chunks.push(event.data.channels)
        else if (event.data?.type === 'done') resolve(event.data)
        else if (event.data?.type === 'error') reject(Error(event.data.message))
      }
      setTimeout(() => reject(Error('Capture timeout')), (scene.durationSeconds + 30) * 1000)
    })
    const captureStartTime = context.currentTime
    const sourceLeadSeconds = BRIDGE_DELAY / RATE
    const snapshotAtFrames = (scene.snapshotOffsetsSeconds ?? []).map(seconds => Math.round((captureStartTime + sourceLeadSeconds + seconds) * RATE))
    capture.port.postMessage({ type: 'start', mode: scene.captureMode ?? 'raw', snapshotAtFrames, snapshotFrames: RATE })
    const sourceStart = context.currentTime + sourceLeadSeconds
    const sourceStartFrame = Math.round(sourceStart * RATE)
    for (const source of sources) source.start(sourceStart)
    for (const { gain, amount } of echoGains) {
      gain.gain.setValueAtTime(amount, sourceStart)
      if (scene.echoOffAtSeconds !== undefined) {
        gain.gain.setValueAtTime(amount, sourceStart + scene.echoOffAtSeconds - 0.02)
        gain.gain.linearRampToValueAtTime(0, sourceStart + scene.echoOffAtSeconds)
      }
    }
    clockSamples.push({ audioFrame: context.currentTime * RATE, wallMs: performance.now(), contextTime: context.currentTime })
    timer = setInterval(() => {
      clockSamples.push({ audioFrame: context.currentTime * RATE, wallMs: performance.now(), contextTime: context.currentTime })
      statusElement.textContent = `${scene.id}: ${(context.currentTime - sourceStart).toFixed(1)} / ${scene.durationSeconds} s`
    }, 1000)
    if (scene.resetAtSeconds !== undefined) {
      resetTimer = setInterval(() => {
        if (context.currentTime < sourceStart + scene.resetAtSeconds) return
        const frame = context.currentTime * RATE
        dry.node.node.port.postMessage({ type: 'RESET' })
        chain.node.node.port.postMessage({ type: 'RESET' })
        aec.port.postMessage({ type: 'reset' })
        resetEvents.push({ contextFrame: frame, sourceSeconds: scene.resetAtSeconds })
        clearInterval(resetTimer)
        resetTimer = null
      }, 10)
    }

    if (scene.loop) {
      await waitAudio(context, sourceStart, scene.durationSeconds)
      for (const source of sources) source.stop()
    } else {
      await Promise.race([
        Promise.all(sources.map(source => new Promise(resolve => { source.onended = resolve }))),
        sleep((scene.durationSeconds + 10) * 1000).then(() => { throw new Error('Source ended timeout') }),
      ])
    }
    await sleep(1200)
    clearInterval(timer)
    timer = null
    clearInterval(resetTimer)
    resetTimer = null
    const aecStats = await getAecStats(aec)
    capture.port.postMessage({ type: 'finish' })
    const timing = await captureDone
    assert(timing.firstFrame !== null, 'Capture did not start')
    if (scene.captureMode === 'telemetry') {
      await upload(`snapshots/${scene.id}`, encodeSnapshots(timing.snapshots), 'application/octet-stream')
    } else {
      await upload(`capture/${scene.id}`, encodeChunks(chunks), 'application/octet-stream')
    }

    const wiring = {
      remoteAudioTracks: remoteTracks.filter(track => track.kind === 'audio').length,
      remoteVideoTracks: remoteTracks.filter(track => track.kind === 'video').length,
      peerAOutboundAudioTracks: peerA.getSenders().filter(sender => sender.track?.kind === 'audio').length,
      peerAOutboundVideoTracks: peerA.getSenders().filter(sender => sender.track?.kind === 'video').length,
      peerBOutboundTracks: peerB.getSenders().filter(sender => sender.track).length,
      htmlAudioVolume: player.volume,
      htmlAudioMuted: player.muted,
      htmlAudioPaused: player.paused,
      htmlAudioReadyState: player.readyState,
      htmlAudioCurrentTime: player.currentTime,
      deafened: false,
      feedbackDucked: false,
      screenAudio: false,
      selfDownlink: false,
      getUserMediaCalls: getUserMediaCalls - gumBefore,
      aecOutputConnectedToPeerOrDestination: false,
      referenceTapBeforeAnalyserAndGain: true,
      referenceGain: referenceGain.gain.value,
      microphoneMixGain: microphoneMix.gain.value,
      remoteTrack: { id: remoteTrack.id, kind: remoteTrack.kind, readyState: remoteTrack.readyState, enabled: remoteTrack.enabled, muted: remoteTrack.muted },
    }
    assert(wiring.remoteAudioTracks === 1 && wiring.remoteVideoTracks === 0, 'Remote track count gate')
    assert(wiring.peerAOutboundAudioTracks === 1 && wiring.peerAOutboundVideoTracks === 0 && wiring.peerBOutboundTracks === 0, 'Peer track count gate')
    assert(wiring.htmlAudioVolume === 1 && !wiring.htmlAudioMuted && !wiring.htmlAudioPaused, 'HTML audio decoder gate')
    assert(wiring.getUserMediaCalls === 0, 'getUserMedia was called')
    const metadata = {
      scene,
      sampleRate: RATE,
      sourceStartFrame,
      captureStartFrame: timing.firstFrame,
      capturedFrames: timing.frameCount,
      snapshotCount: timing.snapshots.length,
      model: SMARTNET_MODEL,
      smartNetOptions: options,
      bridgeDelaySamples: BRIDGE_DELAY,
      wiring,
      aec: { stats: aecStats, failures },
      dry: { stats: dry.latest, history: dry.history, failures: dry.failures },
      chain: { stats: chain.latest, history: chain.history, failures: chain.failures },
      peerA: await rtpStats(peerA),
      peerB: await rtpStats(peerB),
      clockSamples,
      resetEvents,
      postDisposeMessages: 0,
      browser: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      crossOriginIsolated,
      visibilityState: document.visibilityState,
      durationWallSeconds: (performance.now() - startedWall) / 1000,
      boundary: 'One loopback Opus-decoded remote microphone track. The reference is tapped at MediaStreamAudioSourceNode before analyser/gain. Dry and AEC->SmartNet branches are recorder-only; no AEC output is sent to a peer or destination. No getUserMedia, physical microphone, native capture AEC, external SFU or production integration.',
    }
    await upload(`metadata/${scene.id}`, JSON.stringify(metadata), 'application/json')

    disposed = true
    for (const model of models) model.node.dispose()
    aec.disconnect()
    for (const source of sources) { try { source.stop() } catch {} }
    for (const remote of [peerA, peerB]) await remote.close()
    for (const element of players) { element.pause(); element.srcObject = null; element.remove() }
    if (player) { player.pause(); player.srcObject = null; player.remove() }
    await context.close()
    await sleep(100)
    const cleanup = { modelsDisposed: models.length, peersClosed: true, playersRemoved: true, contextClosed: context.state === 'closed', postDisposeMessages }
    await upload(`cleanup/${scene.id}`, JSON.stringify(cleanup), 'application/json')
    return { id: scene.id, durationSeconds: scene.durationSeconds, cleanup, dryStats: dry.latest, chainStats: chain.latest, aecStats: { ...aecStats, timings: undefined }, failures: [...dry.failures, ...chain.failures, ...failures] }
  } catch (error) {
    throw error
  } finally {
    clearInterval(timer)
    clearInterval(resetTimer)
    if (!disposed) {
      disposed = true
      for (const model of models) { try { model.node.dispose() } catch {} }
      try { aec?.disconnect() } catch {}
      for (const source of sources) { try { source.stop() } catch {} }
      for (const peer of [peerA, peerB]) { try { await peer.close() } catch {} }
      for (const element of players) { try { element.pause(); element.srcObject = null; element.remove() } catch {} }
      if (player) { try { player.pause(); player.srcObject = null; player.remove() } catch {} }
      try { await context?.close() } catch {}
    }
  }
}

async function run() {
  startButton.disabled = true
  window.shadowDone = false
  window.shadowError = null
  const summary = { startedAtUtc: new Date().toISOString(), model: SMARTNET_MODEL, smartNetOptions: options, bridgeDelaySamples: BRIDGE_DELAY, scenes: [] }
  try {
    const config = await (await fetch('/__aec-shadow/config.json')).json()
    assert(config.frozenGatesSha256, 'Missing frozen gates')
    summary.configSha256 = config.frozenGatesSha256
    for (const scene of config.scenes) {
      statusElement.textContent = `Запуск ${scene.id}`
      const result = await executeScene(config, scene)
      summary.scenes.push(result)
    }
    summary.completedAtUtc = new Date().toISOString()
    summary.complete = true
    window.shadowSummary = summary
    statusElement.textContent = `ГОТОВО: ${summary.scenes.length} сцен`
  } catch (error) {
    summary.complete = false
    summary.error = errorText(error)
    window.shadowSummary = summary
    window.shadowError = summary.error
    statusElement.textContent = `ОШИБКА: ${summary.error}`
  } finally {
    window.shadowDone = true
    startButton.disabled = false
  }
}

startButton.onclick = run
window.shadowReady = true
window.shadowGetUserMediaCalls = () => getUserMediaCalls
window.shadowRestoreGetUserMedia = () => {
  if (originalGetUserMedia && navigator.mediaDevices) navigator.mediaDevices.getUserMedia = originalGetUserMedia
}

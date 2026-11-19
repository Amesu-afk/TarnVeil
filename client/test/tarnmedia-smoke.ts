import { TarnMediaTransport, type TarnMediaSession } from '../src/lib/net/tarnMediaTransport'

const params = new URLSearchParams(location.search)
const token = params.get('token') ?? ''
const url = params.get('url') ?? 'ws://127.0.0.1:8088/v1/ws'
const label = params.get('label') ?? 'browser'

const connectButton = document.querySelector<HTMLButtonElement>('#connect')!
const cameraButton = document.querySelector<HTMLButtonElement>('#camera')!
const screenButton = document.querySelector<HTMLButtonElement>('#screen')!
const clientEl = document.querySelector<HTMLElement>('#client')!
const statusEl = document.querySelector<HTMLElement>('#status')!
const participantsEl = document.querySelector<HTMLElement>('#participants')!
const speakingEl = document.querySelector<HTMLElement>('#speaking')!
const videosEl = document.querySelector<HTMLElement>('#videos')!
const statsEl = document.querySelector<HTMLElement>('#stats')!
const audioContainer = document.querySelector<HTMLElement>('#audio')!

clientEl.textContent = label
let transport: TarnMediaTransport | null = null
let sourceContext: AudioContext | null = null
let sourceTimer: ReturnType<typeof setInterval> | null = null
let cameraOn = false
let screenOn = false

cameraButton.addEventListener('click', async () => {
  if (!transport) return
  cameraOn = !cameraOn
  await transport.setCameraEnabled(cameraOn)
})

screenButton.addEventListener('click', async () => {
  if (!transport) return
  screenOn = !screenOn
  await transport.setScreenEnabled(screenOn)
})

connectButton.addEventListener('click', async () => {
  connectButton.disabled = true
  statusEl.textContent = 'подключение'
  try {
    if (!token) throw new Error('В URL нет тестового JWT')

    // A deterministic audio source makes the smoke test independent of a real
    // microphone and browser permission dialogs. It is installed only on this
    // local test page and never affects the application bundle.
    sourceContext = new AudioContext()
    const oscillator = sourceContext.createOscillator()
    const gain = sourceContext.createGain()
    const destination = sourceContext.createMediaStreamDestination()
    oscillator.frequency.value = label === 'alice' ? 440 : 660
    gain.gain.value = 0.08
    oscillator.connect(gain)
    gain.connect(destination)
    oscillator.start()
    await sourceContext.resume()
    const canvas = document.createElement('canvas')
    // Real layer sizes matter: a 320×180 source makes the q layer tiny and
    // Chrome may keep only it. The page accepts w/h so the run can choose.
    canvas.width = Number(params.get('w')) || 640
    canvas.height = Number(params.get('h')) || 360
    const context = canvas.getContext('2d')!
    let frame = 0
    const draw = () => {
      context.fillStyle = frame++ % 2 ? '#5b5bd6' : '#2ca58d'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.fillStyle = '#fff'
      context.font = `${Math.round(canvas.height / 6)}px system-ui`
      context.fillText(label, 24, Math.round(canvas.height / 2))
    }
    draw()
    // A background tab pauses requestAnimationFrame; an interval keeps the
    // canvas changing for the automation harness (background timer throttling
    // is disabled by the harness flags).
    sourceTimer = setInterval(draw, 1000 / 15)
    const videoStream = canvas.captureStream(15)
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async (constraints: MediaStreamConstraints) => constraints.video
        ? new MediaStream([videoStream.getVideoTracks()[0].clone()])
        : destination.stream,
    })
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: async () => new MediaStream([videoStream.getVideoTracks()[0].clone()]),
    })

    const session: TarnMediaSession = { backend: 'tarnmedia', token, url, protocolVersion: 1 }
    const turn = params.get('turn')
    if (turn) session.iceServers = [{ urls: turn, username: 'smoke', credential: 'smokepass' }]
    if (params.get('relay') === '1') session.iceTransportPolicy = 'relay'
    transport = new TarnMediaTransport(session, {
      audioProcessing: { echoCancellation: true, noiseSuppression: 'browser', autoGainControl: true, ownVoiceOnly: false, clickSuppression: false },
      webAudioMix: false,
      audioContainer,
      getParticipantVolume: () => 1,
      onConnected: () => {
        statusEl.textContent = 'connected'
        cameraButton.disabled = false
        screenButton.disabled = false
      },
      onDisconnected: (error) => { statusEl.textContent = `disconnected: ${error.message}` },
      onParticipants: (participants) => {
        participantsEl.textContent = participants.map((participant) => participant.username).sort().join(', ') || '—'
      },
      onVideos: (videos) => {
        videosEl.textContent = videos
          .map((video) => `${video.isLocal ? 'local' : video.participantId}:${video.source}`)
          .sort()
          .join(', ') || '—'
      },
      onSpeaking: (usernames) => { speakingEl.textContent = [...usernames].sort().join(', ') || '—' },
      onStats: ({ ping, quality }) => { statsEl.textContent = `${quality}; ping=${ping ?? '—'} ms` },
      onMicError: (error) => { if (error) statusEl.textContent = `mic-error: ${error.message}` },
      onError: (error) => { statusEl.textContent = `error: ${error.message}` },
    })
    ;(window as Window & { __tarnSmoke?: TarnMediaTransport }).__tarnSmoke = transport
    await transport.connect()
    await transport.resumeAudio()
  } catch (error) {
    statusEl.textContent = `failed: ${error instanceof Error ? error.message : String(error)}`
    connectButton.disabled = false
  }
})

window.addEventListener('beforeunload', () => {
  transport?.close()
  if (sourceTimer) clearInterval(sourceTimer)
  void sourceContext?.close()
})

// A stable readiness marker for automated smoke runs: the module is served by
// Vite and transformed on first load, so "page loaded" does not mean the
// handlers are attached yet.
;(window as Window & { __tarnSmokeReady?: boolean }).__tarnSmokeReady = true

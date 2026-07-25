import { createNoiseSuppressorNode } from './noiseSuppressor'
import { createDeepFilterNode } from './deepFilterNet'
import {
  asError,
  cameraConstraints,
  isNeuralMode,
  mediaConstraints,
  micGraphNeeded,
  sameSet,
  selfIsSpeaking,
  SPEAKING_RMS,
  standardDeviation,
  transmitGateOpen,
  type AudioProcessingOptions,
  type TransmitMode,
} from './audioTuning'

export type TarnMediaVideoSource = 'camera' | 'screen'
export type TarnMediaConnectionQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'

export interface TarnMediaSession {
  backend: 'tarnmedia'
  token: string
  url: string
  protocolVersion: number
  iceServers?: RTCIceServer[]
}

export interface TarnMediaParticipant {
  participantId: string
  userId: string
  username: string
  displayName: string
  avatarUrl?: string
  micMuted: boolean
  cameraOn: boolean
  screenOn: boolean
}

export interface AttachableMediaTrack {
  attach(): HTMLMediaElement
  attach(element: HTMLMediaElement): HTMLMediaElement
  detach(): HTMLMediaElement[]
  detach(element: HTMLMediaElement): HTMLMediaElement
}

export interface TarnMediaVideo {
  id: string
  participantId: string
  source: TarnMediaVideoSource
  isLocal: boolean
  track: AttachableMediaTrack
}

export interface TarnMediaStats {
  ping: number | null
  quality: TarnMediaConnectionQuality
}

export interface TarnMediaTransportOptions {
  micId?: string
  speakerId?: string
  cameraId?: string
  audioProcessing: AudioProcessingOptions
  // Усиление входа (%, 100 = без изменений) и режим передачи микрофона.
  micGain?: number
  webAudioMix: boolean
  // Android (и WebView, и мобильный браузер) требует прямых media-дорожек: любая
  // параллельная ветка Web Audio там доигрывается вторым, задержанным голосом и
  // ломает эходав. Единственный путь вывода на этой платформе — <audio>.
  androidAudioPath?: boolean
  // Дожидается применения системного аудиорежима перед захватом микрофона:
  // аппаратный эходав Android цепляется к дорожке в момент её создания.
  awaitCallAudioRoute?: () => Promise<void>
  audioContainer: HTMLElement | null
  getParticipantVolume: (username: string) => number
  onConnected: () => void
  onDisconnected: (error: Error) => void
  onParticipants: (participants: TarnMediaParticipant[]) => void
  onVideos: (videos: TarnMediaVideo[]) => void
  onSpeaking: (usernames: Set<string>) => void
  onStats: (stats: TarnMediaStats) => void
  onMicError: (error: Error | null) => void
  // Сработал/отпустил сторож заводки — UI показывает предупреждение.
  onFeedbackGuard?: (active: boolean) => void
  // Уровень собственного микрофона (0..1, после усиления) — для индикатора и активации голосом.
  onLocalLevel?: (level: number) => void
  // Состояние нейросетевого шумодава: true — работает, false — выбран, но среда не
  // потянула (тогда захват идёт с браузерным), null — режим не выбран. UI показывает
  // это честно, без «включено» вслепую.
  onNoiseSuppressor?: (active: boolean | null) => void
  onError: (error: Error) => void
}

// Режим передачи микрофона: открытый, активация по голосу (VAD) или рация (PTT).
export type TarnMediaTransmitMode = TransmitMode

interface SignalEnvelope {
  event: string
  data?: unknown
}

interface ParticipantSnapshot {
  participants?: TarnMediaParticipant[]
}

interface TrackAssignment {
  mid: string
  trackId: string
  participantId: string
  source: 'microphone' | TarnMediaVideoSource
}

interface TrackSnapshot {
  tracks?: TrackAssignment[]
}

interface RemoteAudio {
  participantId: string
  mediaTrack: MediaStreamTrack
  element: HTMLAudioElement | null
  sourceNode: MediaStreamAudioSourceNode | null
  analyser: AnalyserNode | null
  gain: GainNode | null
  silentGain: GainNode | null
}

const CONNECT_TIMEOUT_MS = 15_000
const DISCONNECTED_GRACE_MS = 5_000

// Сторож акустической заводки. Когда динамик одного устройства попадает в микрофон
// другого, контур замыкается через сеть и каждый круг громче предыдущего — вплоть
// до воя, опасного для слуха. Отличаем заводку от громкой речи по форме сигнала:
// речь всё время скачет и делает паузы, заводка залипает у потолка ровной полкой.
// По одному лишь уровню громкий ровный звук неотличим от заводки, поэтому порог
// стоит там, где живой сигнал не бывает: разгон уходит в насыщение под потолок и
// стоит там колом, а речь и музыка держатся ниже из-за своей динамики и AGC.
// Осознанный размен: заводку ниже 0.85 сторож пропустит, зато не приглушит
// человека, который просто громко говорит, — ложное срабатывание здесь хуже.
// Пороги выверены прогоном на смоделированных уровнях (речь с паузами, крик без
// пауз, ровная музыка, разгон в потолок) — см. коммит.
const FEEDBACK_SAMPLE_MS = 500
const FEEDBACK_WINDOW = 10 // 5 с наблюдения
const FEEDBACK_LEVEL = 0.85 // ниже этого уровня о заводке речи не идёт
const FEEDBACK_STEADINESS = 0.03 // СКО внутри окна: речь так ровно не держится
const FEEDBACK_RELEASE_LEVEL = 0.2 // тишина, по которой возвращаем громкость
// Приглушение не косметика: тише динамик → меньше попадает в чужой микрофон →
// усиление контура падает ниже единицы и вой физически не может нарастать.
const FEEDBACK_DUCK_GAIN = 0.12

export class BrowserMediaTrack implements AttachableMediaTrack {
  readonly mediaStreamTrack: MediaStreamTrack
  private readonly elements = new Set<HTMLMediaElement>()

  constructor(track: MediaStreamTrack) {
    this.mediaStreamTrack = track
  }

  attach(): HTMLMediaElement
  attach(element: HTMLMediaElement): HTMLMediaElement
  attach(element?: HTMLMediaElement): HTMLMediaElement {
    const target = element ?? document.createElement(this.mediaStreamTrack.kind === 'audio' ? 'audio' : 'video')
    target.autoplay = true
    if (target instanceof HTMLVideoElement) target.playsInline = true
    target.srcObject = new MediaStream([this.mediaStreamTrack])
    this.elements.add(target)
    void target.play().catch(() => {})
    return target
  }

  detach(): HTMLMediaElement[]
  detach(element: HTMLMediaElement): HTMLMediaElement
  detach(element?: HTMLMediaElement): HTMLMediaElement | HTMLMediaElement[] {
    if (element) {
      if (this.elements.delete(element)) element.srcObject = null
      return element
    }
    const detached = [...this.elements]
    for (const target of detached) target.srcObject = null
    this.elements.clear()
    return detached
  }

  dispose() {
    this.detach()
  }
}

export class TarnMediaTransport {
  private readonly session: TarnMediaSession
  private readonly options: TarnMediaTransportOptions
  private pc: RTCPeerConnection | null = null
  private ws: WebSocket | null = null
  private messageChain = Promise.resolve()
  private authenticated = false
  private connected = false
  private closedByClient = false
  private disconnectedNotified = false
  private selfParticipantId = ''
  private participants = new Map<string, TarnMediaParticipant>()
  private trackAssignments = new Map<string, TrackAssignment>()

  private microphoneTrack: MediaStreamTrack | null = null
  private cameraTrack: MediaStreamTrack | null = null
  private screenTrack: MediaStreamTrack | null = null
  private microphoneTransceiver: RTCRtpTransceiver | null = null
  private cameraTransceiver: RTCRtpTransceiver | null = null
  private screenTransceiver: RTCRtpTransceiver | null = null
  private publishSlotsInitialized = false
  private muted = false

  // Обработка микрофона: усиление входа + активация голосом/рация.
  // Граф source→gain→analyser→destination поднимаем только когда он нужен
  // (усиление ≠ 100% или режим VAD): иначе публикуем сырую дорожку, чтобы не
  // терять браузерные эхо-/шумоподавление на пути через Web Audio.
  private micDenoiser: AudioWorkletNode | null = null
  private micGain = 100
  private transmitMode: TarnMediaTransmitMode = 'open'
  private vadThreshold = 0.06 // нормализованный RMS-порог активации голосом
  private pttHeld = false
  private gateOpen = true // открыт ли передающий гейт (VAD/PTT), поверх ручного mute
  private vadHangoverUntil = 0
  private micRawTrack: MediaStreamTrack | null = null
  private micSourceNode: MediaStreamAudioSourceNode | null = null
  private micGainNode: GainNode | null = null
  private micAnalyser: AnalyserNode | null = null
  private micDestination: MediaStreamAudioDestinationNode | null = null

  private localVideoTracks = new Map<TarnMediaVideoSource, BrowserMediaTrack>()
  private remoteVideoTracks = new Map<string, {
    id: string
    participantId: string
    source: TarnMediaVideoSource
    mediaTrack: MediaStreamTrack
    track: BrowserMediaTrack
  }>()
  private remoteAudioTracks = new Map<string, RemoteAudio>()
  private audioContext: AudioContext | null = null
  private deafened = false

  private connectResolve: (() => void) | null = null
  private connectReject: ((error: Error) => void) | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null
  private statsTimer: ReturnType<typeof setInterval> | null = null
  private speakingTimer: ReturnType<typeof setInterval> | null = null
  private localLevelTimer: ReturnType<typeof setInterval> | null = null
  private lastLocalLevel = 0
  private previousPackets: { received: number; lost: number } | null = null
  private pingSamples: number[] = []
  private lastSpeaking = new Set<string>()

  private feedbackTimer: ReturnType<typeof setInterval> | null = null
  private feedbackSamples: number[] = []
  private feedbackDucked = false
  // Запас для устройств без inbound audioLevel: уровень считаем из прироста энергии.
  private previousAudioEnergy: { energy: number; duration: number } | null = null

  constructor(session: TarnMediaSession, options: TarnMediaTransportOptions) {
    this.session = session
    this.options = options
    this.micGain = options.micGain ?? 100
  }

  get participantId(): string {
    return this.selfParticipantId
  }

  async connect(): Promise<void> {
    if (this.pc || this.ws) throw new Error('TarnMedia transport уже запущен')
    if (!this.session.token || !this.session.url) throw new Error('Сервер не выдал параметры подключения TarnMedia')
    if (this.session.protocolVersion !== 1) throw new Error(`Версия протокола TarnMedia ${this.session.protocolVersion} не поддерживается`)

    try {
      await this.replaceMicrophoneTrack(await this.captureMicrophone())
    } catch (error) {
      this.options.onMicError(asError(error, 'Не удалось получить доступ к микрофону'))
    }

    const pc = new RTCPeerConnection({ iceServers: this.session.iceServers ?? [] })
    this.pc = pc
    pc.onicecandidate = (event) => {
      if (event.candidate) this.send('candidate', event.candidate.toJSON())
    }
    pc.ontrack = (event) => this.handleRemoteTrack(event)
    pc.onconnectionstatechange = () => this.handleConnectionState()
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState !== 'failed') return
      const error = new Error('TarnMedia: ICE-соединение не установлено')
      if (this.connected) this.notifyDisconnected(error)
      else this.rejectConnect(error)
    }

    const connected = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve
      this.connectReject = reject
      this.connectTimer = setTimeout(() => {
        const error = new Error('TarnMedia не ответил вовремя')
        this.rejectConnect(error)
        this.close()
      }, CONNECT_TIMEOUT_MS)
    })

    const ws = new WebSocket(this.session.url)
    this.ws = ws
    ws.onopen = () => this.send('authenticate', { token: this.session.token })
    ws.onmessage = (event) => {
      this.messageChain = this.messageChain
        .then(() => this.handleSignalMessage(event.data))
        .catch((error) => {
          const normalized = asError(error, 'Ошибка сигналинга TarnMedia')
          this.options.onError(normalized)
          this.rejectConnect(normalized)
          if (this.connected) this.notifyDisconnected(normalized)
        })
    }
    ws.onerror = () => {
      if (!this.connected) this.rejectConnect(new Error('Не удалось связаться с TarnMedia'))
    }
    ws.onclose = (event) => {
      if (this.closedByClient) return
      const detail = event.reason ? `: ${event.reason}` : ''
      const error = new Error(`Соединение с TarnMedia закрыто${detail}`)
      this.rejectConnect(error)
      if (this.connected) this.notifyDisconnected(error)
    }

    return connected
  }

  close() {
    if (this.closedByClient) return
    this.closedByClient = true
    this.clearTimers()
    this.connectReject?.(new Error('Подключение TarnMedia отменено'))
    this.connectResolve = null
    this.connectReject = null

    this.ws?.close(1000, 'client disconnect')
    this.pc?.close()
    this.ws = null
    this.pc = null

    this.stopLocalTrack('microphone')
    this.stopLocalTrack('camera')
    this.stopLocalTrack('screen')
    for (const track of this.localVideoTracks.values()) track.dispose()
    for (const entry of this.remoteVideoTracks.values()) entry.track.dispose()
    for (const key of [...this.remoteAudioTracks.keys()]) this.removeRemoteAudio(key)
    this.localVideoTracks.clear()
    this.remoteVideoTracks.clear()
    this.remoteAudioTracks.clear()
    this.audioContext?.close().catch(() => {})
    this.audioContext = null
    this.options.onSpeaking(new Set())
    this.options.onVideos([])
  }

  async setMuted(muted: boolean): Promise<void> {
    this.muted = muted
    this.applyMicEnabled()
    this.sendMediaState()
  }

  // Усиление входа (%, 100 = без изменений). Если граф уже поднят — крутим GainNode
  // вживую; если нет и усиление отклонилось от 100% — пересобираем захват, чтобы граф появился.
  setMicGain(percent: number): void {
    this.micGain = Math.max(0, Math.min(300, percent))
    // Passing an input track through Web Audio disables the Android WebRTC
    // echo canceller on a number of devices. During a native call the direct
    // capture path is more important than a software gain adjustment.
    if (this.options.androidAudioPath) return
    if (this.micGainNode && this.needsMicGraph()) {
      this.micGainNode.gain.value = this.micGain / 100
    } else if (this.microphoneTrack && this.needsMicGraph() !== !!this.micDestination) {
      // Усиление вернули на 100% и гейт не нужен — граф пора убрать: без него звук
      // идёт сырой дорожкой и не теряет браузерное шумоподавление.
      void this.restartMicrophone(this.options.micId, this.options.audioProcessing)
    }
  }

  // Режим передачи: открытый микрофон, активация голосом (VAD, threshold — нормализованный
  // 0..1 RMS-порог) или рация. VAD требует анализатора — при необходимости поднимаем граф.
  setTransmitPolicy(mode: TarnMediaTransmitMode, threshold: number): void {
    // Voice activation needs an AudioContext analyser. Keep direct capture on
    // Android instead, otherwise echo cancellation no longer sees the output.
    // Native Android calls keep a direct microphone path so the platform AEC
    // continues to work. Neither keyboard PTT nor Web Audio VAD is reliable
    // there, therefore never leave the microphone gated on a phone.
    this.transmitMode = this.options.androidAudioPath ? 'open' : mode
    this.vadThreshold = Math.max(0, Math.min(1, threshold))
    // Пересобираем дорожку в ОБЕ стороны: включили порог — нужен анализатор, вернули
    // на 0 — граф надо убрать, иначе шумоподавление так и останется ослабленным
    // до переподключения.
    if (this.microphoneTrack && this.needsMicGraph() !== !!this.micDestination) {
      void this.restartMicrophone(this.options.micId, this.options.audioProcessing)
    } else {
      this.recomputeGate()
    }
  }

  // Клавиша рации нажата/отпущена (управляется из React).
  setPttHeld(held: boolean): void {
    if (this.pttHeld === held) return
    this.pttHeld = held
    this.recomputeGate()
  }

  // neuralActive по умолчанию берём из живого узла, а не из настроек: выбранный, но
  // не поднявшийся шумодав не повод держать граф Web Audio в тракте.
  private needsMicGraph(neuralActive = !!this.micDenoiser): boolean {
    return micGraphNeeded(
      !!this.options.androidAudioPath,
      this.micGain,
      this.transmitMode,
      this.vadThreshold,
      neuralActive,
    )
  }

  private recomputeGate(): void {
    const open = transmitGateOpen(
      this.transmitMode,
      this.pttHeld,
      this.vadThreshold,
      performance.now() < this.vadHangoverUntil,
    )
    this.gateOpen = open
    this.applyMicEnabled()
  }

  // Дорожка реально передаёт, только когда пользователь не в mute И гейт открыт.
  private applyMicEnabled(): void {
    if (this.microphoneTrack) this.microphoneTrack.enabled = !this.muted && this.gateOpen
  }

  async restartMicrophone(
    micId: string | undefined,
    audioProcessing: TarnMediaTransportOptions['audioProcessing']
  ): Promise<void> {
    this.options.micId = micId
    this.options.audioProcessing = audioProcessing
    try {
      const track = await this.captureMicrophone()
      await this.replaceMicrophoneTrack(track)
      this.options.onMicError(null)
    } catch (error) {
      this.options.onMicError(asError(error, 'Не удалось переключить микрофон'))
      throw error
    }
  }

  async setCameraEnabled(enabled: boolean, cameraId?: string): Promise<void> {
    this.options.cameraId = cameraId
    if (!enabled) {
      await this.cameraTransceiver?.sender.replaceTrack(null)
      this.stopLocalTrack('camera')
      this.localVideoTracks.get('camera')?.dispose()
      this.localVideoTracks.delete('camera')
      this.emitVideos()
      this.sendMediaState()
      return
    }

    const stream = await navigator.mediaDevices.getUserMedia({ video: cameraConstraints(cameraId), audio: false })
    const track = stream.getVideoTracks()[0]
    if (!track) throw new Error('Камера не выдала видеодорожку')
    const previous = this.cameraTrack
    this.cameraTrack = track
    track.onended = () => { void this.setCameraEnabled(false) }
    try {
      await this.cameraTransceiver?.sender.replaceTrack(track)
    } catch (error) {
      this.cameraTrack = previous
      track.stop()
      throw error
    }
    previous?.stop()
    this.localVideoTracks.get('camera')?.dispose()
    this.localVideoTracks.set('camera', new BrowserMediaTrack(track))
    this.emitVideos()
    this.sendMediaState()
  }

  async setScreenEnabled(enabled: boolean): Promise<void> {
    if (!enabled) {
      await this.screenTransceiver?.sender.replaceTrack(null)
      this.stopLocalTrack('screen')
      this.localVideoTracks.get('screen')?.dispose()
      this.localVideoTracks.delete('screen')
      this.emitVideos()
      this.sendMediaState()
      return
    }

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } },
      audio: false
    })
    const track = stream.getVideoTracks()[0]
    if (!track) throw new Error('Демонстрация экрана не выдала видеодорожку')
    const previous = this.screenTrack
    this.screenTrack = track
    track.onended = () => { void this.setScreenEnabled(false) }
    try {
      await this.screenTransceiver?.sender.replaceTrack(track)
    } catch (error) {
      this.screenTrack = previous
      track.stop()
      throw error
    }
    previous?.stop()
    this.localVideoTracks.get('screen')?.dispose()
    this.localVideoTracks.set('screen', new BrowserMediaTrack(track))
    this.emitVideos()
    this.sendMediaState()
  }

  async switchDevices(micId?: string, speakerId?: string, cameraId?: string): Promise<void> {
    const micChanged = micId !== this.options.micId
    const cameraChanged = cameraId !== this.options.cameraId
    this.options.speakerId = speakerId
    if (micChanged) await this.restartMicrophone(micId, this.options.audioProcessing)
    if (cameraChanged && this.cameraTrack) await this.setCameraEnabled(true, cameraId)
    for (const entry of this.remoteAudioTracks.values()) this.applyOutputDevice(entry.element)
  }

  setDeafened(deafened: boolean) {
    this.deafened = deafened
    for (const entry of this.remoteAudioTracks.values()) this.applyRemoteAudioVolume(entry)
  }

  setParticipantVolume(username: string) {
    for (const entry of this.remoteAudioTracks.values()) {
      if (this.participants.get(entry.participantId)?.username === username) this.applyRemoteAudioVolume(entry)
    }
  }

  async resumeAudio(): Promise<void> {
    if (this.audioContext?.state === 'suspended') await this.audioContext.resume().catch(() => {})
    await Promise.all([...this.remoteAudioTracks.values()].map((entry) => entry.element?.play().catch(() => {})))
  }

  // Поднимает нейросетевой шумодав, если он выбран в настройках. Возвращает узел или
  // null — «работаем без него». Заодно сообщает наверх честное состояние для настроек:
  // null — режим не выбран, false — выбран, но среда не потянула, true — работает.
  private async prepareDenoiser(): Promise<AudioWorkletNode | null> {
    const mode = this.options.audioProcessing.noiseSuppression
    // На Android граф Web Audio ломает аппаратный эходав — там только браузерный путь.
    if (!isNeuralMode(mode) || this.options.androidAudioPath) {
      this.options.onNoiseSuppressor?.(null)
      return null
    }
    const ctx = this.getAudioContext()
    if (!ctx) {
      this.options.onNoiseSuppressor?.(false)
      return null
    }
    const node = mode === 'deep'
      ? await createDeepFilterNode(ctx)
      : await createNoiseSuppressorNode(ctx)
    this.options.onNoiseSuppressor?.(!!node)
    return node
  }

  private async captureMicrophone(): Promise<MediaStreamTrack> {
    // Порядок важен: сначала система встаёт в разговорный режим, потом создаём
    // дорожку. Иначе Android отдаёт микрофон без аппаратного эходава и динамик
    // возвращается в него эхом.
    await this.options.awaitCallAudioRoute?.().catch(() => {})
    // Нейросетевой шумодав поднимаем ДО захвата: только зная, что он реально завёлся,
    // можно погасить браузерный в constraints. Иначе при неподнявшемся wasm остались бы
    // вообще без шумоподавления. Узел от дорожки не зависит, так что порядок бесплатный.
    const denoiser = await this.prepareDenoiser()
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: mediaConstraints(
        this.options.micId,
        this.options.audioProcessing,
        this.options.androidAudioPath,
        !!denoiser,
      ),
      video: false
    })
    const raw = stream.getAudioTracks()[0]
    if (!raw) {
      denoiser?.disconnect()
      throw new Error('Микрофон не выдал аудиодорожку')
    }

    // Прошлый граф больше не нужен — гасим (заодно останавливает старую сырую дорожку).
    // Строго после prepareDenoiser: teardown рвёт ПРОШЛЫЙ this.micDenoiser, а новый до
    // этого момента лежит в локальной переменной и под раздачу не попадает.
    this.teardownMicGraph()

    // Без усиления, VAD и нейросети публикуем сырую дорожку: так сохраняются браузерные
    // эхо-/шумоподавление, которые ослабевают при прогоне через Web Audio.
    if (!this.needsMicGraph(!!denoiser)) {
      denoiser?.disconnect() // сюда с поднятым шумодавом не попасть, но узел за собой убираем
      // Но уровень собственного микрофона нужен всегда — им питаются индикатор и
      // обводка говорящего. Вешаем анализатор ОТВОДОМ: он ничего не публикует и никуда
      // не играет, только читает, поэтому сама дорожка остаётся сырой и необработанной.
      // На Android не трогаем Web Audio вовсе — там любая ветка ломает аппаратный эходав.
      if (!this.options.androidAudioPath) {
        try {
          const monitorCtx = this.getAudioContext()
          if (monitorCtx) {
            const monitorSource = monitorCtx.createMediaStreamSource(new MediaStream([raw]))
            const monitorAnalyser = monitorCtx.createAnalyser()
            monitorAnalyser.fftSize = 512
            monitorSource.connect(monitorAnalyser)
            this.micSourceNode = monitorSource
            this.micAnalyser = monitorAnalyser
          }
        } catch {
          /* без индикатора уровня переживём — звук важнее */
        }
      }
      return raw
    }
    const ctx = this.getAudioContext()
    if (!ctx) {
      denoiser?.disconnect()
      return raw // без Web Audio публикуем как есть — лучше сырой звук, чем никакого
    }

    this.micRawTrack = raw
    const source = ctx.createMediaStreamSource(new MediaStream([raw]))
    const gainNode = ctx.createGain()
    gainNode.gain.value = this.micGain / 100
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    const dest = ctx.createMediaStreamDestination()
    // Шумодав ставим ПЕРЕД усилением: RNNoise ждёт сигнал в исходном масштабе, а
    // усиливать уже вычищенный звук правильнее, чем поднимать шум вместе с голосом.
    this.micDenoiser = denoiser
    if (denoiser) {
      source.connect(denoiser)
      denoiser.connect(gainNode)
    } else {
      source.connect(gainNode)
    }
    gainNode.connect(analyser)
    analyser.connect(dest)
    this.micSourceNode = source
    this.micGainNode = gainNode
    this.micAnalyser = analyser
    this.micDestination = dest
    return dest.stream.getAudioTracks()[0]
  }

  private teardownMicGraph(): void {
    this.micDenoiser?.disconnect()
    this.micDenoiser = null
    this.micSourceNode?.disconnect()
    this.micGainNode?.disconnect()
    this.micAnalyser?.disconnect()
    this.micDestination?.disconnect()
    this.micSourceNode = null
    this.micGainNode = null
    this.micAnalyser = null
    this.micDestination = null
    this.micRawTrack?.stop()
    this.micRawTrack = null
  }

  private async replaceMicrophoneTrack(track: MediaStreamTrack): Promise<void> {
    const previous = this.microphoneTrack
    this.microphoneTrack = track
    this.applyMicEnabled()
    track.onended = () => {
      this.options.onMicError(new Error('Микрофон перестал передавать звук'))
      this.sendMediaState()
    }
    try {
      await this.microphoneTransceiver?.sender.replaceTrack(track)
    } catch (error) {
      this.microphoneTrack = previous
      track.stop()
      throw error
    }
    previous?.stop()
    this.sendMediaState()
  }

  private stopLocalTrack(source: 'microphone' | TarnMediaVideoSource) {
    if (source === 'microphone') {
      this.microphoneTrack?.stop()
      this.microphoneTrack = null
      this.teardownMicGraph()
    } else if (source === 'camera') {
      this.cameraTrack?.stop()
      this.cameraTrack = null
    } else {
      this.screenTrack?.stop()
      this.screenTrack = null
    }
  }

  private async handleSignalMessage(raw: unknown): Promise<void> {
    if (typeof raw !== 'string') throw new Error('TarnMedia прислал неподдерживаемый бинарный сигнал')
    const message = JSON.parse(raw) as SignalEnvelope
    switch (message.event) {
      case 'authenticated': {
        const data = message.data as { participantId?: string; protocolVersion?: number }
        if (!data?.participantId || data.protocolVersion !== 1) throw new Error('TarnMedia вернул несовместимый ответ авторизации')
        this.selfParticipantId = data.participantId
        this.authenticated = true
        this.sendMediaState()
        return
      }
      case 'participants': {
        const snapshot = message.data as ParticipantSnapshot
        const participants = Array.isArray(snapshot?.participants) ? snapshot.participants : []
        this.participants = new Map(participants.map((participant) => [participant.participantId, participant]))
        for (const [id, entry] of this.remoteVideoTracks) {
          if (!this.participants.has(entry.participantId)) {
            entry.track.dispose()
            this.remoteVideoTracks.delete(id)
          }
        }
        for (const [id, entry] of this.remoteAudioTracks) {
          if (!this.participants.has(entry.participantId)) this.removeRemoteAudio(id)
        }
        for (const entry of this.remoteAudioTracks.values()) this.applyRemoteAudioVolume(entry)
        this.options.onParticipants(participants)
        this.emitVideos()
        return
      }
      case 'tracks': {
        const snapshot = message.data as TrackSnapshot
        const tracks = Array.isArray(snapshot?.tracks) ? snapshot.tracks : []
        this.trackAssignments = new Map(
          tracks
            .filter((track) => (
              typeof track.mid === 'string'
              && typeof track.trackId === 'string'
              && typeof track.participantId === 'string'
              && ['microphone', 'camera', 'screen'].includes(track.source)
            ))
            .map((track) => [track.mid, track])
        )
        this.reconcileAssignedTracks()
        return
      }
      case 'offer':
        await this.acceptOffer(message.data as RTCSessionDescriptionInit)
        return
      case 'candidate': {
        const pc = this.pc
        if (!pc) return
        await pc.addIceCandidate(message.data as RTCIceCandidateInit)
        return
      }
      case 'error': {
        const detail = message.data as { message?: string }
        throw new Error(detail?.message || 'TarnMedia отклонил сигнал')
      }
      default:
        throw new Error(`TarnMedia прислал неизвестное событие ${message.event}`)
    }
  }

  private async acceptOffer(offer: RTCSessionDescriptionInit) {
    const pc = this.pc
    if (!pc) throw new Error('PeerConnection TarnMedia не создан')
    if (offer.type !== 'offer' || !offer.sdp) throw new Error('TarnMedia прислал некорректный WebRTC offer')
    await pc.setRemoteDescription(offer)
    this.reconcileAssignedTracks()
    await this.initializePublishSlots()
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    this.send('answer', pc.localDescription)
  }

  private async initializePublishSlots() {
    if (this.publishSlotsInitialized) return
    const pc = this.pc
    if (!pc) return
    const transceivers = pc.getTransceivers()
    const audio = transceivers.find((item) => item.receiver.track.kind === 'audio')
    const video = transceivers.filter((item) => item.receiver.track.kind === 'video').slice(0, 2)
    if (!audio || video.length !== 2) throw new Error('TarnMedia не предоставил слоты микрофона, камеры и экрана')

    this.microphoneTransceiver = audio
    this.cameraTransceiver = video[0]
    this.screenTransceiver = video[1]
    // Pion may reuse these transceivers when it later forwards another
    // participant's track. Keep the browser preference bidirectional: against
    // the initial server recvonly offer the answer is still sendonly, while a
    // later sendrecv offer can turn the same m-line into a real downlink.
    for (const transceiver of [audio, video[0], video[1]]) transceiver.direction = 'sendrecv'
    await audio.sender.replaceTrack(this.microphoneTrack)
    await video[0].sender.replaceTrack(this.cameraTrack)
    await video[1].sender.replaceTrack(this.screenTrack)
    this.publishSlotsInitialized = true
  }

  private handleRemoteTrack(event: RTCTrackEvent) {
    const mid = event.transceiver.mid
    if (!mid) return
    const assignment = this.trackAssignments.get(mid) ?? this.assignmentFromTrackId(mid, event.track.id)
    if (assignment) this.addAssignedRemoteTrack(mid, event.track, assignment)
  }

  private assignmentFromTrackId(mid: string, trackId: string): TrackAssignment | null {
    const parts = trackId.split(':')
    if (parts.length < 3) return null
    parts.pop() // SSRC
    const source = parts.pop()
    if (source !== 'microphone' && source !== 'camera' && source !== 'screen') return null
    return { mid, trackId, participantId: parts.join(':'), source }
  }

  private reconcileAssignedTracks() {
    for (const [mid, entry] of this.remoteAudioTracks) {
      const assignment = this.trackAssignments.get(mid)
      if (!assignment || assignment.participantId !== entry.participantId || assignment.source !== 'microphone') {
        this.removeRemoteAudio(mid)
      }
    }
    for (const [mid, entry] of this.remoteVideoTracks) {
      const assignment = this.trackAssignments.get(mid)
      if (!assignment || assignment.participantId !== entry.participantId || assignment.source !== entry.source) {
        entry.track.dispose()
        this.remoteVideoTracks.delete(mid)
      }
    }

    for (const transceiver of this.pc?.getTransceivers() ?? []) {
      const mid = transceiver.mid
      if (!mid) continue
      const assignment = this.trackAssignments.get(mid)
      if (assignment) this.addAssignedRemoteTrack(mid, transceiver.receiver.track, assignment)
    }
    this.emitVideos()
  }

  private addAssignedRemoteTrack(mid: string, track: MediaStreamTrack, assignment: TrackAssignment) {
    if (!assignment.participantId || assignment.participantId === this.selfParticipantId) return
    if (assignment.source === 'microphone' && track.kind === 'audio') {
      const existing = this.remoteAudioTracks.get(mid)
      if (existing?.participantId === assignment.participantId && existing.mediaTrack === track) return
      this.addRemoteAudio(mid, assignment.participantId, track)
      return
    }
    if ((assignment.source !== 'camera' && assignment.source !== 'screen') || track.kind !== 'video') return

    const existing = this.remoteVideoTracks.get(mid)
    if (
      existing?.participantId === assignment.participantId
      && existing.source === assignment.source
      && existing.mediaTrack === track
    ) return
    existing?.track.dispose()
    const adapter = new BrowserMediaTrack(track)
    this.remoteVideoTracks.set(mid, {
      id: assignment.trackId,
      participantId: assignment.participantId,
      source: assignment.source,
      mediaTrack: track,
      track: adapter,
    })
    track.onended = () => {
      const current = this.remoteVideoTracks.get(mid)
      if (current?.mediaTrack !== track) return
      current.track.dispose()
      this.remoteVideoTracks.delete(mid)
      this.emitVideos()
    }
    this.emitVideos()
  }

  private addRemoteAudio(key: string, participantId: string, track: MediaStreamTrack) {
    this.removeRemoteAudio(key)
    const stream = new MediaStream([track])
    const entry: RemoteAudio = {
      participantId,
      mediaTrack: track,
      element: null,
      sourceNode: null,
      analyser: null,
      gain: null,
      silentGain: null
    }

    // На Android приглушённая ветка Web Audio всё равно рендерится — и в WebView,
    // и в мобильном Chrome, — давая вторую задержанную копию речи и заводку.
    // Там <audio> ниже остаётся единственным путём вывода.
    const context = this.options.androidAudioPath ? null : this.getAudioContext()
    if (context) {
      entry.sourceNode = context.createMediaStreamSource(stream)
      entry.analyser = context.createAnalyser()
      entry.analyser.fftSize = 256
      entry.sourceNode.connect(entry.analyser)
      if (this.options.webAudioMix) {
        entry.gain = context.createGain()
        entry.analyser.connect(entry.gain)
        entry.gain.connect(context.destination)
      } else {
        // Keep the analyser graph alive without duplicating the audio that the
        // HTMLMediaElement sends to the selected desktop output device.
        entry.silentGain = context.createGain()
        entry.silentGain.gain.value = 0
        entry.analyser.connect(entry.silentGain)
        entry.silentGain.connect(context.destination)
      }
    }

    if (!this.options.webAudioMix) {
      const element = document.createElement('audio')
      element.autoplay = true
      element.setAttribute('playsinline', '')
      element.srcObject = stream
      this.options.audioContainer?.appendChild(element)
      entry.element = element
      this.applyOutputDevice(element)
      void element.play().catch(() => {})
    }

    this.remoteAudioTracks.set(key, entry)
    this.applyRemoteAudioVolume(entry)
    track.onended = () => {
      if (this.remoteAudioTracks.get(key)?.mediaTrack === track) this.removeRemoteAudio(key)
    }
    this.ensureMediaTimers()
  }

  private removeRemoteAudio(key: string) {
    const entry = this.remoteAudioTracks.get(key)
    if (!entry) return
    entry.element?.remove()
    if (entry.element) entry.element.srcObject = null
    entry.sourceNode?.disconnect()
    entry.analyser?.disconnect()
    entry.gain?.disconnect()
    entry.silentGain?.disconnect()
    this.remoteAudioTracks.delete(key)
  }

  private getAudioContext(): AudioContext | null {
    if (this.audioContext) return this.audioContext
    try {
      // 48 кГц обязательны для RNNoise; для остального графа это тоже нормальная частота.
      this.audioContext = new AudioContext({ sampleRate: 48000 })
      return this.audioContext
    } catch {
      return null
    }
  }

  private applyRemoteAudioVolume(entry: RemoteAudio) {
    const username = this.participants.get(entry.participantId)?.username ?? ''
    const duck = this.feedbackDucked ? FEEDBACK_DUCK_GAIN : 1
    const volume = this.deafened ? 0 : Math.max(0, this.options.getParticipantVolume(username)) * duck
    if (entry.element) {
      entry.element.muted = this.deafened || volume <= 0
      entry.element.volume = Math.min(1, volume)
    }
    if (entry.gain) entry.gain.gain.value = volume
  }

  private applyOutputDevice(element: HTMLAudioElement | null) {
    if (!element || !this.options.speakerId) return
    const output = element as HTMLMediaElement & { setSinkId?: (deviceId: string) => Promise<void> }
    output.setSinkId?.(this.options.speakerId).catch(() => {})
  }

  private emitVideos() {
    const videos: TarnMediaVideo[] = []
    for (const [source, track] of this.localVideoTracks) {
      videos.push({ id: `local:${source}`, participantId: this.selfParticipantId, source, isLocal: true, track })
    }
    for (const entry of this.remoteVideoTracks.values()) {
      const participant = this.participants.get(entry.participantId)
      if (!participant || (entry.source === 'camera' && !participant.cameraOn) || (entry.source === 'screen' && !participant.screenOn)) {
        continue
      }
      videos.push({ id: entry.id, participantId: entry.participantId, source: entry.source, isLocal: false, track: entry.track })
    }
    this.options.onVideos(videos)
  }

  private sendMediaState() {
    this.send('state', {
      micMuted: this.muted || !this.microphoneTrack || this.microphoneTrack.readyState !== 'live',
      cameraOn: Boolean(this.cameraTrack && this.cameraTrack.readyState === 'live'),
      screenOn: Boolean(this.screenTrack && this.screenTrack.readyState === 'live')
    })
  }

  private send(event: string, data: unknown) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    if (event !== 'authenticate' && !this.authenticated) return
    this.ws.send(JSON.stringify({ event, data }))
  }

  private handleConnectionState() {
    const state = this.pc?.connectionState
    if (state === 'connected') {
      if (this.disconnectTimer) clearTimeout(this.disconnectTimer)
      this.disconnectTimer = null
      if (!this.connected) {
        this.connected = true
        this.resolveConnect()
        this.options.onConnected()
        this.ensureMediaTimers()
      }
      return
    }
    if (state === 'disconnected') {
      this.options.onStats({ ping: null, quality: 'lost' })
      if (!this.disconnectTimer) {
        this.disconnectTimer = setTimeout(() => {
          this.notifyDisconnected(new Error('Связь с TarnMedia потеряна'))
        }, DISCONNECTED_GRACE_MS)
      }
      return
    }
    if (state === 'failed' || state === 'closed') {
      this.notifyDisconnected(new Error(`TarnMedia WebRTC: ${state}`))
    }
  }

  private ensureMediaTimers() {
    if (!this.statsTimer) this.statsTimer = setInterval(() => { void this.collectStats() }, 2000)
    if (!this.speakingTimer) this.speakingTimer = setInterval(() => this.collectSpeaking(), 100)
    // Уровень микрофона опрашиваем чаще, чем обводку: при 100 мс гейт активации голосом
    // открывался с задержкой до десятой доли секунды и срезал начало первого слова.
    if (!this.localLevelTimer) this.localLevelTimer = setInterval(() => this.collectLocalLevel(), 25)
    if (!this.feedbackTimer) {
      this.feedbackTimer = setInterval(() => { void this.sampleFeedback() }, FEEDBACK_SAMPLE_MS)
    }
  }

  private async collectStats() {
    const pc = this.pc
    if (!pc || pc.connectionState !== 'connected') return
    try {
      const report = await pc.getStats()
      let rtt: number | null = null
      let received = 0
      let lost = 0
      report.forEach((stat) => {
        const value = stat as RTCStats & {
          type: string
          nominated?: boolean
          selected?: boolean
          state?: string
          currentRoundTripTime?: number
          packetsReceived?: number
          packetsLost?: number
        }
        if (
          value.type === 'candidate-pair'
          && (value.nominated || value.selected)
          && value.state === 'succeeded'
          && typeof value.currentRoundTripTime === 'number'
        ) rtt = value.currentRoundTripTime * 1000
        if (value.type === 'inbound-rtp') {
          received += value.packetsReceived ?? 0
          lost += Math.max(0, value.packetsLost ?? 0)
        }
      })

      if (rtt !== null) {
        this.pingSamples.push(rtt)
        if (this.pingSamples.length > 4) this.pingSamples.shift()
      }
      const ping = this.pingSamples.length >= 2
        ? Math.round(this.pingSamples.reduce((sum, sample) => sum + sample, 0) / this.pingSamples.length)
        : null

      let lossRate = 0
      if (this.previousPackets) {
        const receivedDelta = Math.max(0, received - this.previousPackets.received)
        const lostDelta = Math.max(0, lost - this.previousPackets.lost)
        const total = receivedDelta + lostDelta
        if (total > 0) lossRate = lostDelta / total
      }
      this.previousPackets = { received, lost }
      const quality: TarnMediaConnectionQuality = ping === null
        ? 'unknown'
        : ping < 100 && lossRate < 0.02
          ? 'excellent'
          : ping < 250 && lossRate < 0.05
            ? 'good'
            : 'poor'
      this.options.onStats({ ping, quality })
    } catch {
      // Statistics are optional; a failed sample must not interrupt the call.
    }
  }

  // Уровень входящего звука берём из getStats, а не из Web Audio: на Android
  // анализатора нет — там параллельная ветка Web Audio запрещена (см. addRemoteAudio).
  private async readInboundLevel(): Promise<number | null> {
    const pc = this.pc
    if (!pc || pc.connectionState !== 'connected') return null
    const report = await pc.getStats()
    let level: number | null = null
    let energy = 0
    let duration = 0
    report.forEach((stat) => {
      const value = stat as RTCStats & {
        type: string
        kind?: string
        audioLevel?: number
        totalAudioEnergy?: number
        totalSamplesDuration?: number
      }
      if (value.type !== 'inbound-rtp' || value.kind !== 'audio') return
      // Берём самого громкого: заводка идёт по одному участнику, усреднение её размоет.
      if (typeof value.audioLevel === 'number') level = Math.max(level ?? 0, value.audioLevel)
      energy += value.totalAudioEnergy ?? 0
      duration += value.totalSamplesDuration ?? 0
    })
    if (level !== null) {
      this.previousAudioEnergy = { energy, duration }
      return level
    }
    // audioLevel не отдан — восстанавливаем RMS из прироста энергии за интервал.
    const previous = this.previousAudioEnergy
    this.previousAudioEnergy = { energy, duration }
    if (!previous) return null
    const energyDelta = energy - previous.energy
    const durationDelta = duration - previous.duration
    if (energyDelta <= 0 || durationDelta <= 0) return 0
    return Math.min(1, Math.sqrt(energyDelta / durationDelta))
  }

  private async sampleFeedback() {
    let level: number | null = null
    try {
      level = await this.readInboundLevel()
    } catch {
      return // Статистика необязательна: сбой замера не должен трогать звонок.
    }
    if (level === null) return

    this.feedbackSamples.push(level)
    if (this.feedbackSamples.length > FEEDBACK_WINDOW) this.feedbackSamples.shift()
    if (this.feedbackSamples.length < FEEDBACK_WINDOW) return

    if (!this.feedbackDucked) {
      // Залипло у потолка и почти не колеблется — это контур, а не голос. Разброс
      // меряем через СКО: размах пик-к-пику ловит одиночный выброс, а не форму.
      const floor = Math.min(...this.feedbackSamples)
      if (floor >= FEEDBACK_LEVEL && standardDeviation(this.feedbackSamples) <= FEEDBACK_STEADINESS) {
        this.setFeedbackDucked(true)
      }
      return
    }
    if (Math.max(...this.feedbackSamples) <= FEEDBACK_RELEASE_LEVEL) this.setFeedbackDucked(false)
  }

  private setFeedbackDucked(active: boolean) {
    if (this.feedbackDucked === active) return
    this.feedbackDucked = active
    this.feedbackSamples = [] // Новое решение принимаем по свежему окну, не по хвосту старого.
    for (const entry of this.remoteAudioTracks.values()) this.applyRemoteAudioVolume(entry)
    this.options.onFeedbackGuard?.(active)
  }

  // Уровень собственного микрофона (после усиления) — питает индикатор и активацию голосом.
  private collectLocalLevel() {
    const analyser = this.micAnalyser
    if (!analyser) {
      this.lastLocalLevel = 0
      return
    }
    const samples = new Uint8Array(analyser.fftSize)
    analyser.getByteTimeDomainData(samples)
    let sum = 0
    for (const sample of samples) {
      const normalized = (sample - 128) / 128
      sum += normalized * normalized
    }
    const level = Math.sqrt(sum / samples.length)
    this.lastLocalLevel = level
    this.options.onLocalLevel?.(level)
    if (this.transmitMode === 'vad') {
      // Порог с «хвостом» (hangover), чтобы гейт не дрожал в паузах между словами.
      if (level >= this.vadThreshold) this.vadHangoverUntil = performance.now() + 320
      this.recomputeGate()
    }
  }

  private collectSpeaking() {
    const speaking = new Set<string>()
    // Себя в этот перебор добавляем отдельно: собственного голоса среди remoteAudioTracks
    // нет по определению, поэтому раньше говорящий видел обводку у кого угодно, кроме себя.
    const me = this.participants.get(this.selfParticipantId)?.username
    if (me && selfIsSpeaking(this.lastLocalLevel, this.muted, this.gateOpen)) speaking.add(me)
    for (const entry of this.remoteAudioTracks.values()) {
      const analyser = entry.analyser
      const username = this.participants.get(entry.participantId)?.username
      if (!analyser || !username) continue
      const samples = new Uint8Array(analyser.fftSize)
      analyser.getByteTimeDomainData(samples)
      let sum = 0
      for (const sample of samples) {
        const normalized = (sample - 128) / 128
        sum += normalized * normalized
      }
      if (Math.sqrt(sum / samples.length) > SPEAKING_RMS) speaking.add(username)
    }
    if (!sameSet(speaking, this.lastSpeaking)) {
      this.lastSpeaking = speaking
      this.options.onSpeaking(speaking)
    }
  }

  private resolveConnect() {
    if (this.connectTimer) clearTimeout(this.connectTimer)
    this.connectTimer = null
    this.connectResolve?.()
    this.connectResolve = null
    this.connectReject = null
  }

  private rejectConnect(error: Error) {
    if (this.connectTimer) clearTimeout(this.connectTimer)
    this.connectTimer = null
    this.connectReject?.(error)
    this.connectResolve = null
    this.connectReject = null
  }

  private notifyDisconnected(error: Error) {
    if (this.closedByClient || this.disconnectedNotified) return
    this.disconnectedNotified = true
    this.clearTimers()
    this.options.onDisconnected(error)
  }

  private clearTimers() {
    if (this.connectTimer) clearTimeout(this.connectTimer)
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer)
    if (this.statsTimer) clearInterval(this.statsTimer)
    if (this.speakingTimer) clearInterval(this.speakingTimer)
    if (this.localLevelTimer) clearInterval(this.localLevelTimer)
    if (this.feedbackTimer) clearInterval(this.feedbackTimer)
    this.connectTimer = null
    this.disconnectTimer = null
    this.statsTimer = null
    this.speakingTimer = null
    this.localLevelTimer = null
    this.lastLocalLevel = 0
    this.feedbackTimer = null
  }
}

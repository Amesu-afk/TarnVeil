import { createClickSuppressorNode, installInputNoiseHints } from '../audio/clickSuppressor'
import { createSmartNetNode, smartNetOptionsForAudioProcessing, type SmartNetStats } from '../audio/smartnet'
import { readAnalyserRms } from '../audio/analyserRms'
import { createDeepFilterNode, onDeepFilterFailure } from '../audio/deepFilterNet'
import { createComfortNoise, type ComfortNoise } from '../audio/comfortNoise'
import { createFrontGainStaging, type FrontGainStaging } from '../audio/frontGainStaging'
import { createOwnVoiceGate, spectralBrightness, type OwnVoiceGate } from '../audio/ownVoiceGate'
import { createVoiceLeveler, type VoiceLeveler } from '../audio/voiceLeveler'
import { preferMicrophonePacketDuration, readVoicePacketDuration, type VoicePacketDuration } from './voicePacketDuration'
import {
  asError,
  audioLevelFromStats,
  cameraConstraints,
  clickSuppressionProfile,
  clickSuppressorRunsBeforeDenoiser,
  clampUserVolume,
  remoteVolumeSettings,
  configureVoiceLimiter,
  effectiveClickSuppression,
  effectiveOwnVoiceGate,
  isNeuralMode,
  mediaConstraints,
  micGraphNeeded,
  sameSet,
  selfIsSpeaking,
  voiceLimiterNeeded,
  speakingWithHold,
  SpeakingFloor,
  SPEAKING_HOLD_MS,
  standardDeviation,
  transmitGateOpen,
  type AudioEnergySnapshot,
  type AudioProcessingOptions,
  type NoiseSuppressionMode,
  type TransmitMode,
} from '../audio/audioTuning'
import {
  DEFAULT_SCREEN_SHARE_SETTINGS,
  normalizeScreenShareSettings,
  screenShareMaxBitrate,
  screenShareVideoConstraints,
  type ScreenShareSettings,
} from '../screenShare'

export type TarnMediaVideoSource = 'camera' | 'screen'
// Звук демонстрации едет отдельной дорожкой, а не подмешивается в микрофон:
// заглушённый микрофон не должен выключать то, что показывают, а шумодав и
// автоусиление, настроенные на голос, не должны трогать музыку и игру.
export type TarnMediaAudioSource = 'microphone' | 'screenAudio'
export type TarnMediaConnectionQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'

export interface TarnMediaSession {
  backend: 'tarnmedia'
  token: string
  url: string
  protocolVersion: number
  iceServers?: RTCIceServer[]
  // Relay-only deployments (for example when only TURN is reachable) can force
  // every media path through the relay.
  iceTransportPolicy?: RTCIceTransportPolicy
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
  // Какой путь выбрал ICE: 'srflx/udp', 'relay/tcp' и так далее. По нему видно,
  // что именно режет сеть — прямой путь не проходит, а relay работает, или наоборот.
  path?: string
}

export interface TarnMediaTransportOptions {
  micId?: string
  speakerId?: string
  cameraId?: string
  audioProcessing: AudioProcessingOptions
  // Усиление входа (%, 100 = без изменений) и режим передачи микрофона.
  micGain?: number
  // These are deliberately constructor options: the initial capture starts
  // before React has a chance to run the live-policy effect.
  transmitMode?: TarnMediaTransmitMode
  vadThreshold?: number
  webAudioMix: boolean
  // Desktop can trade more RTP packets for less encoder buffering. Android
  // retains its existing packet duration until physical-device validation.
  voicePacketDuration?: VoicePacketDuration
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
  // Отдельный подавитель щелчков тоже может не поднять AudioWorklet. Не оставляем
  // включённый тумблер единственным (и ложным) признаком того, что обработка работает.
  onClickSuppressor?: (active: boolean | null) => void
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
  source: TarnMediaAudioSource | TarnMediaVideoSource
}

interface TrackSnapshot {
  tracks?: TrackAssignment[]
}

interface RemoteAudio {
  participantId: string
  source: TarnMediaAudioSource
  mediaTrack: MediaStreamTrack
  element: HTMLAudioElement | null
  sourceNode: MediaStreamAudioSourceNode | null
  analyser: AnalyserNode | null
  gain: GainNode | null
  silentGain: GainNode | null
  // Куда уходит усиленный звук, когда вывод идёт через <audio>: элементу нельзя
  // задать громкость выше единицы, а узлу можно, поэтому элемент питается потоком
  // из графа, а не сырой дорожкой. Выбор устройства вывода при этом сохраняется —
  // setSinkId живёт на элементе, а не на потоке.
  boosted: boolean
  boostLimiter: DynamicsCompressorNode | null
  // Во сколько раз просили поднять и какой у этого собеседника фон. Усиление
  // применяется к голосу, а не к паузе: иначе вместе с ним растёт и комфортный шум,
  // который подмешивает отправитель, и на верхних значениях он снова слышен.
  boostTarget: number
  boostFloor: number
  previousAudioEnergy: AudioEnergySnapshot | null
}

interface AudioStatsLevel {
  level: number | null
  snapshot: AudioEnergySnapshot | null
}

function readAudioStatsLevel(
  report: RTCStatsReport,
  acceptedTypes: ReadonlySet<string>,
  previous: AudioEnergySnapshot | null,
): AudioStatsLevel {
  let directLevel: number | null = null
  let snapshot: AudioEnergySnapshot | null = null
  report.forEach((stat) => {
    const value = stat as RTCStats & {
      type: string
      kind?: string
      mediaType?: string
      audioLevel?: number
      totalAudioEnergy?: number
      totalSamplesDuration?: number
    }
    if (!acceptedTypes.has(value.type)) return
    const kind = value.kind ?? value.mediaType
    if (kind && kind !== 'audio') return

    if (typeof value.audioLevel === 'number') {
      directLevel = Math.max(directLevel ?? 0, value.audioLevel)
    }
    if (
      typeof value.totalAudioEnergy === 'number'
      && typeof value.totalSamplesDuration === 'number'
      && (!snapshot || value.totalSamplesDuration >= snapshot.duration)
    ) {
      snapshot = {
        energy: value.totalAudioEnergy,
        duration: value.totalSamplesDuration,
      }
    }
  })

  if (directLevel === null && !snapshot) return { level: null, snapshot: null }
  const current = snapshot ?? previous ?? { energy: 0, duration: 0 }
  return {
    level: audioLevelFromStats(directLevel, current, previous),
    snapshot: current,
  }
}

const REMOTE_SPEAKING_STATS = new Set(['inbound-rtp', 'track'])
const LOCAL_SPEAKING_STATS = new Set(['media-source', 'audio-source', 'track', 'outbound-rtp'])

interface MicrophoneCaptureRequest {
  micId?: string
  audioProcessing: AudioProcessingOptions
  micGain: number
  transmitMode: TarnMediaTransmitMode
  vadThreshold: number
}

// Битрейт голоса. WebRTC по умолчанию отдаёт Opus примерно на 32 кбит/с — этого хватает
// на разборчивость, но голос звучит узко и «телефонно» независимо от того, насколько
// хорошо отработал шумодав. 64 кбит/с — обычный уровень голосовых чатов; при плохой сети
// WebRTC сам опустится ниже, это потолок, а не требование.
export const VOICE_BITRATE = 64000

// Камера снимается в 720p/30; без явного потолка браузер отдаёт до нескольких
// мегабит на человека, и одна включённая камера в комнате на 25 участников
// превращается в десятки мегабит исходящего с SFU.
export const CAMERA_BITRATE = 1_200_000
export const CAMERA_MAX_FRAMERATE = 30

// Simulcast layer budgets match TARNMEDIA_SIMULCAST_LAYERS defaults on the SFU.
// A layer switch is only useful if both sides agree on what each RID costs.
const SIMULCAST_BITRATES: Record<string, number> = { q: 150_000, h: 400_000, f: CAMERA_BITRATE }

interface SimulcastLimit {
  bitrate: number
  framerate: number
}

type SimulcastBudgets = Record<string, number>

function defaultSimulcastBudgets(): SimulcastBudgets {
  return { ...SIMULCAST_BITRATES }
}

// The server sends its configured budgets in `authenticated`; this keeps the
// encoder and the selector on the same numbers when an operator changes
// TARNMEDIA_SIMULCAST_LAYERS.
function parseSimulcastBudgets(raw: unknown): SimulcastBudgets {
  const budgets = defaultSimulcastBudgets()
  if (!Array.isArray(raw)) return budgets
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const { rid, bitrate } = entry as { rid?: unknown; bitrate?: unknown }
    if (typeof rid !== 'string' || !['q', 'h', 'f'].includes(rid)) continue
    if (typeof bitrate !== 'number' || !Number.isFinite(bitrate) || bitrate <= 0) continue
    budgets[rid] = Math.round(bitrate)
  }
  return budgets
}

function cameraSimulcastLimit(rid: string, budgets: SimulcastBudgets): SimulcastLimit {
  return { bitrate: budgets[rid] ?? SIMULCAST_BITRATES[rid] ?? CAMERA_BITRATE, framerate: CAMERA_MAX_FRAMERATE }
}

function cameraSimulcastEncodings(budgets: SimulcastBudgets): RTCRtpEncodingParameters[] {
  return [
    { rid: 'q', scaleResolutionDownBy: 4, maxBitrate: cameraSimulcastLimit('q', budgets).bitrate, maxFramerate: CAMERA_MAX_FRAMERATE },
    { rid: 'h', scaleResolutionDownBy: 2, maxBitrate: cameraSimulcastLimit('h', budgets).bitrate, maxFramerate: CAMERA_MAX_FRAMERATE },
    { rid: 'f', scaleResolutionDownBy: 1, maxBitrate: cameraSimulcastLimit('f', budgets).bitrate, maxFramerate: CAMERA_MAX_FRAMERATE },
  ]
}

// Screen content keeps two layers: text is already readable on the middle one,
// and a third encoding would cost the sharer's uplink for very little.
function screenSimulcastEncodings(maxBitrate: number, frameRate: number, budgets: SimulcastBudgets): RTCRtpEncodingParameters[] {
  const middle = budgets.h ?? SIMULCAST_BITRATES.h
  return [
    {
      rid: 'h',
      scaleResolutionDownBy: 2,
      maxBitrate: Math.min(middle, Math.max(1, Math.round(maxBitrate / 2))),
      maxFramerate: frameRate,
    },
    { rid: 'f', scaleResolutionDownBy: 1, maxBitrate, maxFramerate: frameRate },
  ]
}

// Просим и обратную сторону: maxaveragebitrate — предел для встречного потока,
// useinbandfec — восстановление потерянных пакетов (слышно на плохой сети),
// stereo=0 — голосу вторая дорожка не нужна, зато полоса вся достаётся моно.
export function preferVoiceQuality(sdp: string): string {
  const payload = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000/i)?.[1]
  if (!payload) return sdp
  const line = new RegExp(`a=fmtp:${payload} (.*)`)
  if (line.test(sdp)) {
    return sdp.replace(line, (_m, params: string) => {
      const kept = params
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part && !/^(maxaveragebitrate|stereo|useinbandfec)=/i.test(part))
      kept.push(`maxaveragebitrate=${VOICE_BITRATE}`, 'stereo=0', 'useinbandfec=1')
      return `a=fmtp:${payload} ${kept.join(';')}`
    })
  }
  // Строки SDP разделяются именно CRLF — с одним переводом строки описание
  // становится невалидным и setLocalDescription его отвергает.
  return sdp.replace(
    new RegExp(`(a=rtpmap:${payload}\\s+opus/48000[^\\r\\n]*)`),
    `$1\r\na=fmtp:${payload} maxaveragebitrate=${VOICE_BITRATE};stereo=0;useinbandfec=1`
  )
}

interface CapturedMicrophone {
  track: MediaStreamTrack
  rawTrack: MediaStreamTrack
  denoiser: AudioWorkletNode | null
  denoiserMode: AudioProcessingOptions['noiseSuppression']
  denoiserDispose: (() => void) | null
  denoiserOnFailure: ((listener: () => void) => () => void) | null
  denoiserFailureUnsubscribe: (() => void) | null
  denoiserBypass?: () => boolean
  denoiserOnStats?: (listener: (stats: SmartNetStats) => void) => () => void
  denoiserStatsUnsubscribe?: (() => void) | null
  denoiserFailureHandled?: boolean
  externalFallbackActive?: boolean
  clickSuppressor: AudioWorkletNode | null
  clickSuppressorActive: boolean | null
  clickSuppressorBeforeDenoiser: boolean
  inputNoiseHintsDispose: (() => void) | null
  sourceNode: MediaStreamAudioSourceNode | null
  gainNode: GainNode | null
  voiceLeveler: VoiceLeveler | null
  limiter: DynamicsCompressorNode | null
  analyser: AnalyserNode | null
  preGainAnalyser?: AnalyserNode | null
  // Нормализация уровня до шумодава и её отвод для оценки (только с живой моделью).
  frontStaging?: FrontGainStaging | null
  preDenoiserAnalyser?: AnalyserNode | null
  fallbackDelay?: DelayNode | null
  fallbackGain?: GainNode | null
  destination: MediaStreamAudioDestinationNode | null
  noiseSuppressor: boolean | null
  ownVoiceGate: OwnVoiceGate | null
  comfortNoise: ComfortNoise | null
  connected: boolean
}

interface PreparedDenoiser {
  node: AudioWorkletNode | null
  active: boolean | null
  // У «Умного» за узлом стоит ещё и Worker с моделью: его надо гасить вместе с захватом,
  // иначе на каждый перезапуск микрофона в памяти оставался бы лишний рантайм onnx.
  dispose: (() => void) | null
  onFailure: ((listener: () => void) => () => void) | null
  bypass?: () => boolean
  onStats?: (listener: (stats: SmartNetStats) => void) => () => void
}

const CONNECT_TIMEOUT_MS = 15_000
// The publish offer can lose a glare against the SFU's own offer (an ICE restart
// arrives first). The server rejects it while its offer is in flight, so the
// client retries once the transport is stable again. The budget is deliberately
// longer than one ICE gathering round: the answer waits for candidates.
const PUBLISH_OFFER_RETRY_MS = 400
const PUBLISH_OFFER_RETRIES = 25
// Оборванный путь — это чаще всего смена сети, а не мёртвый собеседник. SFU
// отвечает на застой перезапуском ICE (три попытки с интервалом в три секунды),
// а клиент-ответчик возвращается в connecting сам, как только применит offer с
// новыми credentials. Поэтому состояние failed больше не приговор: и
// disconnected, и failed ждут одно и то же окно.
//
// Окно держим короче, чем весь перебор рестартов на стороне SFU (3 попытки ×
// 3 с = 9 с): пока SFU ещё пробует, клиент просто ждёт, а если путь не вернулся
// — возвращается сам, с новыми credentials и новой TURN-аллокацией. Вместе с
// первой задержкой переподключения (2 с) и временем нового connect (≈2 с) это
// укладывается в серверное окно восстановления звонка (CALL_RECONNECT_GRACE_MS,
// 15 с) с запасом в несколько секунд: клиент возвращается, пока сервер ещё
// помнит об участнике.
const DISCONNECTED_GRACE_MS = 8_000

// Короткий разрыв при начальной выборке ICE-пути — обычное дело, особенно когда
// клиент собирает host, srflx и relay одновременно. Показывать «Связь потеряна»
// сразу нечестно: путь часто оживает за доли секунды, а пользователь успевает
// увидеть ложный обрыв в самом начале разговора.
const LOST_QUALITY_DELAY_MS = 1_500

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

// Восстановление нейрошумодава после сбоя в рантайме или срыва старта. Один
// транзиентный отказ (overrun под игровой нагрузкой, холодная загрузка модели
// дольше бюджета) раньше хоронил «Умное» до конца звонка: собеседник слышал
// сырые щелчки и дыхание, а отказ прятался в мелкой строке настроек. Теперь
// попытка повторяется по кулдауну, но бюджет ограничен — детерминированно
// падающая модель не должна каждые несколько секунд дёргать микрофон
// перезапусками цепочки.
const DENOISER_RECOVERY_DELAY_MS = 5_000
const DENOISER_RECOVERY_MAX_ATTEMPTS = 3

export class BrowserMediaTrack implements AttachableMediaTrack {
  readonly mediaStreamTrack: MediaStreamTrack
  private readonly elements = new Set<HTMLMediaElement>()

  constructor(track: MediaStreamTrack, private readonly onAttachmentChange?: (attached: boolean) => void) {
    this.mediaStreamTrack = track
  }

  attach(): HTMLMediaElement
  attach(element: HTMLMediaElement): HTMLMediaElement
  attach(element?: HTMLMediaElement): HTMLMediaElement {
    const target = element ?? document.createElement(this.mediaStreamTrack.kind === 'audio' ? 'audio' : 'video')
    target.autoplay = true
    if (target instanceof HTMLVideoElement) target.playsInline = true
    target.srcObject = new MediaStream([this.mediaStreamTrack])
    const wasAttached = this.elements.size > 0
    this.elements.add(target)
    if (!wasAttached) this.onAttachmentChange?.(true)
    void target.play().catch(() => {})
    return target
  }

  detach(): HTMLMediaElement[]
  detach(element: HTMLMediaElement): HTMLMediaElement
  detach(element?: HTMLMediaElement): HTMLMediaElement | HTMLMediaElement[] {
    if (element) {
      if (this.elements.delete(element)) {
        element.srcObject = null
        if (this.elements.size === 0) this.onAttachmentChange?.(false)
      }
      return element
    }
    const detached = [...this.elements]
    for (const target of detached) target.srcObject = null
    this.elements.clear()
    if (detached.length > 0) this.onAttachmentChange?.(false)
    return detached
  }

  dispose() {
    this.detach()
  }
}

export class TarnMediaTransport {
  private readonly session: TarnMediaSession
  private readonly options: TarnMediaTransportOptions
  private readonly voicePacketDuration: VoicePacketDuration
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
  private microphoneCapture: CapturedMicrophone | null = null
  private cameraTrack: MediaStreamTrack | null = null
  private screenTrack: MediaStreamTrack | null = null
  private screenAudioTrack: MediaStreamTrack | null = null
  private screenSettings: ScreenShareSettings = { ...DEFAULT_SCREEN_SHARE_SETTINGS }
  private screenCaptureRevision = 0
  private microphoneTransceiver: RTCRtpTransceiver | null = null
  private cameraTransceiver: RTCRtpTransceiver | null = null
  private screenTransceiver: RTCRtpTransceiver | null = null
  // null, если сервер старый и слота под звук экрана не предложил: демонстрация
  // тогда идёт без звука, как раньше, а не падает.
  private screenAudioTransceiver: RTCRtpTransceiver | null = null
  private publishSlotsInitialized = false
  // New-protocol publisher: the client offers its own media slots with
  // sendEncodings, and the SFU answers after ICE gathering. publishAnswered
  // gates downstream offers so the two offers never cross on one transport.
  private publishMode = false
  private publishAnswered = false
  // Set while a publish offer is being created/sent or is awaiting an answer.
  // A second offer created in that window is a glare the SFU can only reject.
  private publishOfferInFlight = false
  private publishOfferRetryTimer: ReturnType<typeof setTimeout> | null = null
  private publishOfferAttempts = 0
  // Layer budgets advertised by the server (TARNMEDIA_SIMULCAST_LAYERS).
  private simulcastBudgets: SimulcastBudgets = defaultSimulcastBudgets()
  private muted = false
  // Restart requests may overlap while DeepFilter/WASM or a device prompt is
  // pending. Every request gets a revision and runs through this queue so an
  // older result can never replace (or tear down) the newer capture.
  private microphoneRestartRevision = 0
  private activeMicrophoneRevision = 0
  private microphoneRestartChain: Promise<void> = Promise.resolve()
  private microphoneRestartInFlight = false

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
  private micVoiceLeveler: VoiceLeveler | null = null
  private micFrontStaging: FrontGainStaging | null = null
  private micPreDenoiserAnalyser: AnalyserNode | null = null
  private micLimiter: DynamicsCompressorNode | null = null
  private micAnalyser: AnalyserNode | null = null
  private micDestination: MediaStreamAudioDestinationNode | null = null
  // Гейт «только мой голос»: решение принимается в опросе уровня микрофона, поэтому
  // узел нужен и здесь, а не только в описании захвата.
  private micOwnVoiceGate: OwnVoiceGate | null = null
  // После runtime-сбоя новый захват сразу поднимается с браузерным шумодавом
  // (модель не должна попадать в цикл «сломался → перезапуск» в ту же секунду),
  // но это не приговор на весь звонок: scheduleDenoiserRecovery повторит попытку
  // по кулдауну в ограниченном бюджете, а успех сбросит счётчик.
  private smartnetRuntimeDisabled = false
  private deepRuntimeDisabled = false
  private denoiserRecoveryTimer: ReturnType<typeof setTimeout> | null = null
  private denoiserRecoveryMode: NoiseSuppressionMode | null = null
  private denoiserRecoveryAttempts = 0
  // Возврат вкладки: таймер recovery в фоне троттлится браузером до минуты,
  // а контексты могут уснуть — форсируем немедленную попытку и resume.
  private readonly onVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible' || this.closedByClient) return
    void this.audioContext?.resume().catch(() => {})
    void this.micGraphContext?.resume().catch(() => {})
    if (this.denoiserRecoveryTimer !== null) {
      clearTimeout(this.denoiserRecoveryTimer)
      this.denoiserRecoveryTimer = null
      const mode = this.denoiserRecoveryMode
      this.denoiserRecoveryMode = null
      if (mode) this.runDenoiserRecovery(mode)
    }
  }
  // Отдельный контекст графа микрофона на 48 кГц — см. getMicGraphContext.
  private micGraphContext: AudioContext | null = null
  // The pause gate can fail independently of the main SmartNet worker. Allow
  // one transparent capture restart per call, then stay on the fail-open model
  // output instead of looping microphone restarts. A VAD-only failure no
  // longer reaches this path: the gate continues on the model head.
  private pauseGateRestartAttempted = false

  private localVideoTracks = new Map<TarnMediaVideoSource, BrowserMediaTrack>()
  private remoteVideoTracks = new Map<string, {
    id: string
    participantId: string
    source: TarnMediaVideoSource
    mediaTrack: MediaStreamTrack
    track: BrowserMediaTrack
  }>()
  private remoteAudioTracks = new Map<string, RemoteAudio>()
  private watchedScreenParticipants = new Set<string>()
  private contextOutputDevice: string | null = null
  private contextOutputFailed: string | null = null
  private contextOutputRevision = 0
  private contextOutputRequest: { deviceId: string; promise: Promise<void> } | null = null
  private contextOutputQueue: Promise<void> = Promise.resolve()
  private audioContext: AudioContext | null = null
  private deafened = false

  private connectResolve: (() => void) | null = null
  private connectReject: ((error: Error) => void) | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null
  // «Связь потеряна» показываем только после LOST_QUALITY_DELAY_MS, чтобы
  // субсекундный disconnected при старте не мигал ложной тревогой в UI.
  private lostQualityTimer: ReturnType<typeof setTimeout> | null = null
  private lostQualityReported = false
  private statsTimer: ReturnType<typeof setInterval> | null = null
  private speakingTimer: ReturnType<typeof setInterval> | null = null
  private localLevelTimer: ReturnType<typeof setInterval> | null = null
  // Медиа-состояние повторяем периодически: SFU держит микрофон закрытым до
  // первого `state`, а гейт VAD/PTT может открыться позже авторизации. Если
  // один кадр `state` потерян, без повтора паблишер останется навсегда тихим,
  // и watchdog SFU это не заметит (такая тишина легитимна по дизайну).
  private stateTimer: ReturnType<typeof setInterval> | null = null
  private lastLocalLevel = 0
  private previousPackets: { received: number; lost: number } | null = null
  private pingSamples: number[] = []
  // Путь, выбранный ICE ('srflx/udp', 'relay/tcp'): попадает в сообщение об
  // обрыве, чтобы по жалобе было видно, чем именно шло соединение.
  private reportedPath = ''
  private lastSpeaking = new Set<string>()
  private speakingUntil = new Map<string, number>()
  // Свой порог обводки на каждого говорящего: тихий микрофон и громкий одинаково
  // заслуживают ровной индикации (см. SpeakingFloor).
  private speakingFloors = new Map<string, SpeakingFloor>()
  private speakingSampleInFlight = false
  private previousLocalSpeakingEnergy: AudioEnergySnapshot | null = null

  private feedbackTimer: ReturnType<typeof setInterval> | null = null
  private boostTimer: ReturnType<typeof setInterval> | null = null
  private feedbackSamples: number[] = []
  private feedbackDucked = false
  // Запас для устройств без inbound audioLevel: уровень считаем из прироста энергии.
  private previousAudioEnergy: { energy: number; duration: number } | null = null

  constructor(session: TarnMediaSession, options: TarnMediaTransportOptions) {
    this.session = session
    this.options = options
    this.voicePacketDuration = options.androidAudioPath ? 20 : options.voicePacketDuration ?? readVoicePacketDuration()
    this.micGain = options.micGain ?? 100
    this.transmitMode = options.androidAudioPath ? 'open' : options.transmitMode ?? 'open'
    this.vadThreshold = Math.max(0, Math.min(1, options.vadThreshold ?? 0.06))
    this.recomputeGate()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange)
    }
  }

  get participantId(): string {
    return this.selfParticipantId
  }

  async connect(): Promise<void> {
    if (this.closedByClient) throw new DOMException('Подключение TarnMedia отменено', 'AbortError')
    if (this.pc || this.ws) throw new Error('TarnMedia transport уже запущен')
    if (!this.session.token || !this.session.url) throw new Error('Сервер не выдал параметры подключения TarnMedia')
    if (this.session.protocolVersion !== 1) throw new Error(`Версия протокола TarnMedia ${this.session.protocolVersion} не поддерживается`)

    try {
      await this.restartMicrophone(this.options.micId, this.options.audioProcessing)
    } catch (error) {
      if (!this.closedByClient) this.options.onMicError(asError(error, 'Не удалось получить доступ к микрофону'))
    }

    // Leaving while the denoiser or permission prompt is pending must not
    // resurrect a closed transport with a new peer, socket and timeout.
    if (this.closedByClient) throw new DOMException('Подключение TarnMedia отменено', 'AbortError')

    const pc = new RTCPeerConnection({
      iceServers: this.session.iceServers ?? [],
      iceTransportPolicy: this.session.iceTransportPolicy,
    })
    this.pc = pc
    pc.onicecandidate = (event) => {
      if (event.candidate) this.send('candidate', event.candidate.toJSON())
    }
    pc.ontrack = (event) => this.handleRemoteTrack(event)
    pc.onconnectionstatechange = () => this.handleConnectionState()
    pc.oniceconnectionstatechange = () => this.handleIceConnectionState()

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
    ws.onopen = () => this.send('authenticate', {
      token: this.session.token,
      // The server ignores these fields when it predates the publish-offer
      // protocol, and then the legacy offer/answer path below is used.
      publish: true,
      simulcast: !this.options.androidAudioPath,
    })
    ws.onmessage = (event) => {
      this.messageChain = this.messageChain
        .then(() => this.handleSignalMessage(event.data))
        .catch((error) => {
          const normalized = asError(error, 'Ошибка сигналинга TarnMedia')
          this.options.onError(normalized)
          // Один битый или неизвестный кадр — не повод рвать живой звонок. До
          // подключения ошибка фатальна (авторизация не состоялась), после —
          // сообщаем и продолжаем: разрыв транспорта приходит своими onclose/
          // connectionstatechange, а не через разбор сообщения.
          if (!this.connected) this.rejectConnect(normalized)
        })
    }
    ws.onerror = () => {
      if (!this.connected) this.rejectConnect(new Error('Не удалось связаться с TarnMedia'))
    }
    ws.onclose = (event) => {
      if (this.closedByClient) return
      const detail = event.reason ? `: ${event.reason}` : ''
      const error = new Error(event.reason === 'room participant limit reached'
        ? 'Комната заполнена. Попробуйте войти позже.'
        : `Соединение с TarnMedia закрыто${detail}`)
      this.rejectConnect(error)
      if (this.connected) this.notifyDisconnected(error)
    }

    return connected
  }

  close() {
    if (this.closedByClient) return
    this.closedByClient = true
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
    this.screenCaptureRevision += 1
    this.invalidatePendingMicrophoneRestart()
    this.microphoneRestartInFlight = false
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
    this.stopLocalTrack('screenAudio')
    for (const track of this.localVideoTracks.values()) track.dispose()
    for (const entry of this.remoteVideoTracks.values()) entry.track.dispose()
    for (const key of [...this.remoteAudioTracks.keys()]) this.removeRemoteAudio(key)
    this.localVideoTracks.clear()
    this.remoteVideoTracks.clear()
    this.remoteAudioTracks.clear()
    this.watchedScreenParticipants.clear()
    if (this.boostTimer) { clearInterval(this.boostTimer); this.boostTimer = null }
    this.audioContext?.close().catch(() => {})
    this.audioContext = null
    this.micGraphContext?.close().catch(() => {})
    this.micGraphContext = null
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
    const nextGain = Math.max(0, Math.min(300, percent))
    if (this.micGain === nextGain) return
    this.micGain = nextGain
    // Passing an input track through Web Audio disables the Android WebRTC
    // echo canceller on a number of devices. During a native call the direct
    // capture path is more important than a software gain adjustment.
    if (this.options.androidAudioPath) return
    const restartWasInFlight = this.microphoneRestartInFlight
    this.invalidatePendingMicrophoneRestart()
    let needsRestart = restartWasInFlight
    if (this.micGainNode && this.needsMicGraph()) {
      this.micGainNode.gain.value = this.micGain / 100
    }
    if (this.microphoneTrack && this.needsMicGraph() !== !!this.micDestination) {
      // Усиление вернули на 100% и гейт не нужен — граф пора убрать: без него звук
      // идёт сырой дорожкой и не теряет браузерное шумоподавление.
      needsRestart = true
    }
    // Лимитер появляется и исчезает вместе с усилением выше 100%, а вставить узел в
    // середину живой цепочки нечем — пересобираем захват.
    if (this.microphoneTrack && this.micDestination && voiceLimiterNeeded(this.micGain) !== !!this.micLimiter) {
      needsRestart = true
    }
    if (needsRestart) void this.restartMicrophone(this.options.micId, this.options.audioProcessing)
  }

  // Режим передачи: открытый микрофон, активация голосом (VAD, threshold — нормализованный
  // 0..1 RMS-порог) или рация. VAD требует анализатора — при необходимости поднимаем граф.
  setTransmitPolicy(mode: TarnMediaTransmitMode, threshold: number): void {
    // Voice activation needs an AudioContext analyser. Keep direct capture on
    // Android instead, otherwise echo cancellation no longer sees the output.
    // Native Android calls keep a direct microphone path so the platform AEC
    // continues to work. Neither keyboard PTT nor Web Audio VAD is reliable
    // there, therefore never leave the microphone gated on a phone.
    const nextThreshold = Math.max(0, Math.min(1, threshold))
    if (this.options.androidAudioPath) {
      this.transmitMode = 'open'
      this.vadThreshold = nextThreshold
      this.recomputeGate()
      return
    }
    const nextMode = mode
    const changed = this.transmitMode !== nextMode || this.vadThreshold !== nextThreshold
    const restartWasInFlight = this.microphoneRestartInFlight
    if (changed) this.invalidatePendingMicrophoneRestart()
    this.transmitMode = nextMode
    this.vadThreshold = nextThreshold
    // Close PTT/VAD immediately, even if rebuilding the Web Audio graph will
    // take a while. This is also what makes a policy change safe during a
    // pending filter/device restart.
    this.recomputeGate()
    // Пересобираем дорожку в ОБЕ стороны: включили порог — нужен анализатор, вернули
    // на 0 — граф надо убрать, иначе шумоподавление так и останется ослабленным
    // до переподключения.
    if (changed && (restartWasInFlight || (this.microphoneTrack && this.needsMicGraph() !== !!this.micDestination))) {
      void this.restartMicrophone(this.options.micId, this.options.audioProcessing)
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
    return this.needsMicGraphFor({
      micId: this.options.micId,
      audioProcessing: this.options.audioProcessing,
      micGain: this.micGain,
      transmitMode: this.transmitMode,
      vadThreshold: this.vadThreshold,
    }, neuralActive)
  }

  private needsMicGraphFor(request: MicrophoneCaptureRequest, neuralActive: boolean): boolean {
    return micGraphNeeded(
      !!this.options.androidAudioPath,
      request.micGain,
      request.transmitMode,
      request.vadThreshold,
      neuralActive,
      // neuralActive = «модель реально поднялась»: во fallback интегрированные в неё
      // фильтры возвращаются на тумблеры, и граф поднимается уже под них.
      effectiveOwnVoiceGate(
        request.audioProcessing.noiseSuppression,
        request.audioProcessing.ownVoiceOnly,
        neuralActive,
      ),
      effectiveClickSuppression(
        request.audioProcessing.noiseSuppression,
        request.audioProcessing.clickSuppression,
        neuralActive,
      ),
    )
  }

  private recomputeGate(): void {
    const open = transmitGateOpen(
      this.transmitMode,
      this.pttHeld,
      this.vadThreshold,
      performance.now() < this.vadHangoverUntil,
    )
    const changed = this.gateOpen !== open
    this.gateOpen = open
    this.applyMicEnabled()
    // micMuted represents the user's manual mute, while micTransmitting
    // represents the effective RTP path. Only the latter changes for PTT/VAD.
    if (changed) this.sendMediaState()
  }

  // Дорожка реально передаёт, только когда пользователь не в mute И гейт открыт.
  private applyMicEnabled(): void {
    if (this.microphoneTrack) this.microphoneTrack.enabled = !this.muted && this.gateOpen
  }

  async restartMicrophone(
    micId: string | undefined,
    audioProcessing: TarnMediaTransportOptions['audioProcessing']
  ): Promise<void> {
    const revision = ++this.microphoneRestartRevision
    this.microphoneRestartInFlight = true
    this.options.micId = micId
    const previousNoiseMode = this.options.audioProcessing.noiseSuppression
    // Явное переключение режима пользователем считается новой попыткой: блокировки
    // и бюджет восстановления сбрасываются. Внутренний fallback вызывает restart
    // с тем же режимом — там блокировку снимает только scheduleDenoiserRecovery.
    if (audioProcessing.noiseSuppression !== 'smartnet' || previousNoiseMode !== 'smartnet') {
      this.smartnetRuntimeDisabled = false
      this.pauseGateRestartAttempted = false
    }
    if (audioProcessing.noiseSuppression !== 'deep' || previousNoiseMode !== 'deep') {
      this.deepRuntimeDisabled = false
    }
    if (audioProcessing.noiseSuppression !== previousNoiseMode) this.clearDenoiserRecovery()
    // A caller may reuse and mutate its settings object. Keep the exact
    // request that was current at this point, not a live reference to it.
    this.options.audioProcessing = { ...audioProcessing }
    const request: MicrophoneCaptureRequest = {
      micId,
      audioProcessing: { ...audioProcessing },
      micGain: this.micGain,
      transmitMode: this.transmitMode,
      vadThreshold: this.vadThreshold,
    }

    return this.enqueueMicrophoneRestart(async () => {
      try {
        if (!this.isCurrentMicrophoneRestart(revision)) return
        let capture: CapturedMicrophone
        try {
          capture = await this.captureMicrophone(request)
        } catch (error) {
          // A superseded request must not surface an error for the current
          // device/filter choice.
          if (this.isCurrentMicrophoneRestart(revision)) {
            const normalized = asError(error, 'Не удалось переключить микрофон')
            this.options.onMicError(normalized)
            throw normalized
          }
          return
        }

        if (!this.isCurrentMicrophoneRestart(revision)) {
          this.disposeCapturedMicrophone(capture)
          return
        }

        try {
          const installed = await this.replaceMicrophoneCapture(capture, revision)
          if (installed) this.options.onMicError(null)
        } catch (error) {
          if (!this.isCurrentMicrophoneRestart(revision)) return
          const normalized = asError(error, 'Не удалось переключить микрофон')
          this.options.onMicError(normalized)
          throw normalized
        }
      } finally {
        if (revision === this.microphoneRestartRevision) this.microphoneRestartInFlight = false
      }
    })
  }

  private invalidatePendingMicrophoneRestart(): void {
    this.microphoneRestartRevision += 1
  }

  private isCurrentMicrophoneRestart(revision: number): boolean {
    return !this.closedByClient && revision === this.microphoneRestartRevision
  }

  private enqueueMicrophoneRestart<T>(task: () => Promise<T>): Promise<T> {
    const queued = this.microphoneRestartChain.then(task, task)
    this.microphoneRestartChain = queued.then(() => undefined, () => undefined)
    return queued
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
    if (this.publishSlotsInitialized && !this.cameraTransceiver) {
      // Иначе камера захватывалась бы и молча никуда не уходила.
      track.stop()
      throw new Error('Сервер не предоставил слот камеры')
    }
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
    await this.applyCameraEncoding()
    this.emitVideos()
    this.sendMediaState()
  }

  async setScreenEnabled(enabled: boolean, settings: ScreenShareSettings = DEFAULT_SCREEN_SHARE_SETTINGS): Promise<void> {
    const revision = ++this.screenCaptureRevision
    if (!enabled) {
      await this.screenTransceiver?.sender.replaceTrack(null)
      await this.screenAudioTransceiver?.sender.replaceTrack(null)
      this.stopLocalTrack('screen')
      this.stopLocalTrack('screenAudio')
      this.localVideoTracks.get('screen')?.dispose()
      this.localVideoTracks.delete('screen')
      this.emitVideos()
      this.sendMediaState()
      return
    }

    if (this.closedByClient) return
    if (this.publishSlotsInitialized && !this.screenTransceiver) {
      // Системный выбор источника уже был бы показан зря: публиковать экран некуда.
      throw new Error('Сервер не предоставил слот демонстрации экрана')
    }
    const normalized = normalizeScreenShareSettings(settings)
    const stream = await this.captureDisplay(normalized, revision)
    // A picker can outlive its settings dialog or the call itself. Never attach
    // the result of a canceled/older request, and release all captured sources.
    if (this.closedByClient || revision !== this.screenCaptureRevision) {
      for (const captured of [...stream.getVideoTracks(), ...stream.getAudioTracks()]) captured.stop()
      return
    }
    const track = stream.getVideoTracks()[0]
    if (!track) {
      for (const captured of stream.getAudioTracks()) captured.stop()
      throw new Error('Демонстрация экрана не выдала видеодорожку')
    }
    // Звук приходит, только если человек отметил его в системном окне выбора
    // (а на весь экран — только там, где это умеет платформа). Его отсутствие
    // не ошибка: показ идёт молча, как и до появления слота.
    const capturedAudio = stream.getAudioTracks()[0] ?? null
    const audioTrack = normalized.audio ? capturedAudio : null
    if (!normalized.audio) capturedAudio?.stop()
    if ('contentHint' in track) track.contentHint = normalized.frameRate === 60 ? 'motion' : 'detail'
    const previous = this.screenTrack
    this.screenTrack = track
    track.onended = () => {
      if (this.screenTrack === track) void this.setScreenEnabled(false)
    }
    try {
      await this.screenTransceiver?.sender.replaceTrack(track)
    } catch (error) {
      this.screenTrack = previous
      track.stop()
      audioTrack?.stop()
      throw error
    }
    if (this.closedByClient || revision !== this.screenCaptureRevision) {
      track.stop()
      audioTrack?.stop()
      return
    }
    previous?.stop()
    this.screenSettings = normalized

    const previousAudio = this.screenAudioTrack
    this.screenAudioTrack = audioTrack
    if (audioTrack) {
      // Останов звука без остановки картинки (в Chrome звук можно отключить
      // из системной плашки «Вы показываете экран») не должен гасить показ.
      audioTrack.onended = () => {
        if (this.screenAudioTrack !== audioTrack) return
        this.screenAudioTrack = null
        void this.screenAudioTransceiver?.sender.replaceTrack(null)
      }
    }
    try {
      await this.screenAudioTransceiver?.sender.replaceTrack(audioTrack)
    } catch {
      // Слот звука мог не достаться (сервер старее клиента) — показываем без звука.
      this.screenAudioTrack = null
      audioTrack?.stop()
    }
    if (previousAudio !== audioTrack) previousAudio?.stop()

    if (this.closedByClient || revision !== this.screenCaptureRevision) return
    await this.applyScreenEncoding()
    if (this.closedByClient || revision !== this.screenCaptureRevision) return

    this.localVideoTracks.get('screen')?.dispose()
    this.localVideoTracks.set('screen', new BrowserMediaTrack(track))
    this.emitVideos()
    this.sendMediaState()
  }

  // Просим звук вместе с картинкой, но не ценой самой демонстрации: часть браузеров
  // (Firefox) на `audio` в getDisplayMedia отвечает отказом всему запросу целиком,
  // и без второй попытки показать экран стало бы нельзя вообще.
  private async captureDisplay(settings: ScreenShareSettings, revision: number): Promise<MediaStream> {
    const video = screenShareVideoConstraints(settings)
    if (!settings.audio) return navigator.mediaDevices.getDisplayMedia({ video, audio: false })
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video,
        // Звук экрана обрабатывать как микрофон нельзя: эхоподавитель принял бы
        // его за эхо собеседника и выел, а шумодав — за шум.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      })
    } catch (error) {
      if (this.closedByClient || revision !== this.screenCaptureRevision) throw new DOMException('Screen capture canceled', 'AbortError')
      // Отказ пользователя («Отмена» в окне выбора) повторять бессмысленно.
      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) throw error
      return await navigator.mediaDevices.getDisplayMedia({ video, audio: false })
    }
  }

  async switchDevices(micId?: string, speakerId?: string, cameraId?: string): Promise<void> {
    const micChanged = micId !== this.options.micId
    const cameraChanged = cameraId !== this.options.cameraId
    this.options.speakerId = speakerId
    if (this.audioContext) this.ensureContextOutput(this.audioContext)
    for (const entry of this.remoteAudioTracks.values()) {
      this.applyOutputDevice(entry.element)
      this.applyRemoteAudioVolume(entry)
    }
    await this.contextOutputRequest?.promise
    if (micChanged) await this.restartMicrophone(micId, this.options.audioProcessing)
    if (cameraChanged && this.cameraTrack) await this.setCameraEnabled(true, cameraId)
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
    await Promise.all(
      [...this.remoteAudioTracks.values()].map(async (entry) => {
        await entry.element?.play().catch(() => {})
      })
    )
  }

  // Поднимает нейросетевой шумодав, если он выбран в настройках. Возвращает узел или
  // null — «работаем без него». Заодно сообщает наверх честное состояние для настроек:
  // null — режим не выбран, false — выбран, но среда не потянула, true — работает.
  private async prepareDenoiser(processing: AudioProcessingOptions): Promise<PreparedDenoiser> {
    const mode = processing.noiseSuppression
    // На Android граф Web Audio ломает аппаратный эходав — там только браузерный путь.
    if (!isNeuralMode(mode) || this.options.androidAudioPath) {
      return { node: null, active: null, dispose: null, onFailure: null }
    }
    if ((mode === 'smartnet' && this.smartnetRuntimeDisabled) || (mode === 'deep' && this.deepRuntimeDisabled)) {
      return { node: null, active: false, dispose: null, onFailure: null }
    }
    const ctx = this.getMicGraphContext()
    if (!ctx) {
      return { node: null, active: false, dispose: null, onFailure: null }
    }
    if (mode === 'deep') {
      const node = await createDeepFilterNode(ctx)
      return { node, active: !!node, dispose: null, onFailure: node ? (listener) => onDeepFilterFailure(node, listener) : null }
    }
    const smartnet = await createSmartNetNode(ctx, smartNetOptionsForAudioProcessing(processing))
    return {
      node: smartnet?.node ?? null,
      active: !!smartnet,
      dispose: smartnet?.dispose ?? null,
      onFailure: smartnet?.onFailure ?? null,
      bypass: smartnet?.bypass,
      onStats: smartnet?.onStats,
    }
  }

  // Узел подавителя щелчков или null — «работаем без него». На Android графа нет.
  // denoiserActive — поднялась ли нейросеть: во fallback подавитель слушает тумблер.
  private async prepareClickSuppressor(processing: AudioProcessingOptions, denoiserActive: boolean): Promise<AudioWorkletNode | null> {
    if (!effectiveClickSuppression(processing.noiseSuppression, processing.clickSuppression, denoiserActive)
      || this.options.androidAudioPath) return null
    const ctx = this.getMicGraphContext()
    if (!ctx) return null
    return createClickSuppressorNode(ctx, clickSuppressionProfile(processing.noiseSuppression))
  }

  private async captureMicrophone(request: MicrophoneCaptureRequest): Promise<CapturedMicrophone> {
    if (this.closedByClient) throw new DOMException('Подключение TarnMedia отменено', 'AbortError')
    // Порядок важен: сначала система встаёт в разговорный режим, потом создаём
    // дорожку. Иначе Android отдаёт микрофон без аппаратного эходава и динамик
    // возвращается в него эхом.
    await this.options.awaitCallAudioRoute?.().catch(() => {})
    if (this.closedByClient) throw new DOMException('Подключение TarnMedia отменено', 'AbortError')
    // Нейросетевой шумодав поднимаем ДО захвата: только зная, что он реально завёлся,
    // можно погасить браузерный в constraints. Иначе при неподнявшемся wasm остались бы
    // вообще без шумоподавления. Узел от дорожки не зависит, так что порядок бесплатный.
    const preparedDenoiser = await this.prepareDenoiser(request.audioProcessing)
    const denoiser = preparedDenoiser.node
    // Подавитель щелчков поднимаем там же и по той же причине: узел от дорожки не
    // зависит, а знать заранее, что он завёлся, полезно для честного состояния в UI.
    let clickSuppressor: AudioWorkletNode | null = null
    let stream: MediaStream
    try {
      if (this.closedByClient) throw new DOMException('Подключение TarnMedia отменено', 'AbortError')
      clickSuppressor = await this.prepareClickSuppressor(request.audioProcessing, !!denoiser)
      if (this.closedByClient) throw new DOMException('Подключение TarnMedia отменено', 'AbortError')
      stream = await navigator.mediaDevices.getUserMedia({
        audio: mediaConstraints(
          request.micId,
          request.audioProcessing,
          this.options.androidAudioPath,
          !!denoiser,
        ),
        video: false
      })
      if (this.closedByClient) {
        stream.getTracks().forEach(track => track.stop())
        throw new DOMException('Подключение TarnMedia отменено', 'AbortError')
      }
    } catch (error) {
      preparedDenoiser.dispose?.()
      clickSuppressor?.disconnect()
      throw error
    }
    const raw = stream.getAudioTracks()[0]
    if (!raw) {
      stream.getTracks().forEach((track) => track.stop())
      preparedDenoiser.dispose?.()
      clickSuppressor?.disconnect()
      throw new Error('Микрофон не выдал аудиодорожку')
    }

    try {
    // Без усиления, VAD и нейросети публикуем сырую дорожку: так сохраняются браузерные
    // эхо-/шумоподавление, которые ослабевают при прогоне через Web Audio.
    if (!this.needsMicGraphFor(request, !!denoiser)) {
      // Но уровень собственного микрофона нужен всегда — им питаются индикатор и
      // обводка говорящего. Вешаем анализатор ОТВОДОМ: он ничего не публикует и никуда
      // не играет, только читает, поэтому сама дорожка остаётся сырой и необработанной.
      // На Android не трогаем Web Audio вовсе — там любая ветка ломает аппаратный эходав.
      let monitorSource: MediaStreamAudioSourceNode | null = null
      let monitorAnalyser: AnalyserNode | null = null
      if (!this.options.androidAudioPath) {
        try {
          const monitorCtx = this.getAudioContext()
          if (monitorCtx) {
            monitorSource = monitorCtx.createMediaStreamSource(new MediaStream([raw]))
            monitorAnalyser = monitorCtx.createAnalyser()
            monitorAnalyser.fftSize = 512
          }
        } catch {
          /* без индикатора уровня переживём — звук важнее */
        }
      }
      return {
        track: raw,
        rawTrack: raw,
        denoiser: null,
        denoiserMode: request.audioProcessing.noiseSuppression,
        denoiserDispose: preparedDenoiser.dispose,
        denoiserOnFailure: preparedDenoiser.onFailure,
        denoiserFailureUnsubscribe: null,
        clickSuppressor: null,
        clickSuppressorActive: effectiveClickSuppression(
          request.audioProcessing.noiseSuppression,
          request.audioProcessing.clickSuppression,
          !!denoiser,
        ) && !this.options.androidAudioPath ? false : null,
        clickSuppressorBeforeDenoiser: false,
        inputNoiseHintsDispose: null,
        sourceNode: monitorSource,
        gainNode: null,
        voiceLeveler: null,
        limiter: null,
        analyser: monitorAnalyser,
        destination: null,
        noiseSuppressor: preparedDenoiser.active,
        ownVoiceGate: null,
        comfortNoise: null,
        connected: false,
      }
    }
    const ctx = this.getMicGraphContext()
    if (!ctx) {
      return {
        track: raw,
        rawTrack: raw,
        denoiser: null,
        denoiserMode: request.audioProcessing.noiseSuppression,
        denoiserDispose: preparedDenoiser.dispose,
        denoiserOnFailure: preparedDenoiser.onFailure,
        denoiserFailureUnsubscribe: null,
        clickSuppressor: null,
        clickSuppressorActive: effectiveClickSuppression(
          request.audioProcessing.noiseSuppression,
          request.audioProcessing.clickSuppression,
          !!denoiser,
        ) && !this.options.androidAudioPath ? false : null,
        clickSuppressorBeforeDenoiser: false,
        inputNoiseHintsDispose: null,
        sourceNode: null,
        gainNode: null,
        voiceLeveler: null,
        limiter: null,
        analyser: null,
        destination: null,
        noiseSuppressor: preparedDenoiser.active,
        ownVoiceGate: null,
        comfortNoise: null,
        connected: false,
      }
    }
    // Контекст мог подняться suspended (создан до жеста пользователя): без
    // resume граф молчит, а ворклет честно рапортует «работает». Жест для
    // resume уже был (вход в звонок), промис просто доводит состояние.
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})

    const source = ctx.createMediaStreamSource(new MediaStream([raw]))
    const gainNode = ctx.createGain()
    gainNode.gain.value = request.micGain / 100
    // Пользовательский autoGainControl для нейросетевых режимов реализуем после
    // шумодава. Так тихий голос выравнивается без предварительного подъёма фона.
    const voiceLeveler = denoiser && request.audioProcessing.autoGainControl
      ? createVoiceLeveler(
        ctx,
        request.audioProcessing.noiseSuppression === 'deep' ? 'strong' : 'balanced',
      )
      : null
    // Manual gain is applied after denoising. A fast limiter keeps 150–200%
    // from clipping the MediaStream/Opus input when a user suddenly speaks
    // loudly, while leaving normal speech below -3 dB untouched.
    // При усилении 100% и ниже лимитера в цепочке нет: там он ничего не спасает, зато
    // проваливает голос на каждый громкий щелчок (см. voiceLimiterNeeded).
    const limiter = voiceLimiterNeeded(request.micGain)
      ? configureVoiceLimiter(ctx.createDynamicsCompressor())
      : null
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 512
    // Observe denoised speech before the leveler, manual gain and limiter.
    const preGainAnalyser = denoiser ? ctx.createAnalyser() : null
    if (preGainAnalyser) preGainAnalyser.fftSize = 512
    // Нормализация уровня ДО модели: у неё нет собственной нормализации, а
    // браузерный AGC в нейрорежимах выключен — тихий микрофон модель видит вне
    // обучающего диапазона уровней. Makeup после шумодава возвращает масштаб.
    const frontStaging = denoiser ? createFrontGainStaging(ctx) : null
    const preDenoiserAnalyser = denoiser ? ctx.createAnalyser() : null
    if (preDenoiserAnalyser) preDenoiserAnalyser.fftSize = 512
    // Keep a native delayed reserve warm for a stopped AudioWorklet processor.
    // Its gain is zero throughout normal processing, so it adds no signal/latency.
    const fallbackDelay = denoiser && request.audioProcessing.noiseSuppression === 'smartnet' ? ctx.createDelay(0.1) : null
    const fallbackGain = fallbackDelay ? ctx.createGain() : null
    if (fallbackDelay) { fallbackDelay.channelCount = 1; fallbackDelay.channelCountMode = 'explicit' }
    if (fallbackGain) fallbackGain.gain.value = 0
    const dest = ctx.createMediaStreamDestination()
    // Гейт «только мой голос» — последним звеном, после анализатора: он должен слышать
    // сигнал ДО собственного приглушения, иначе закрылся бы навсегда.
    const ownVoiceGate = effectiveOwnVoiceGate(
      request.audioProcessing.noiseSuppression,
      request.audioProcessing.ownVoiceOnly,
      !!denoiser,
    ) ? createOwnVoiceGate(ctx) : null
    // Шумодав ставим ПЕРЕД усилением: модель видит нормализованный staging-ом
    // уровень, а усиливать уже вычищенный звук правильнее, чем поднимать шум вместе с голосом.
    return {
      track: dest.stream.getAudioTracks()[0],
      rawTrack: raw,
      denoiser,
      denoiserMode: request.audioProcessing.noiseSuppression,
      denoiserDispose: preparedDenoiser.dispose,
      denoiserOnFailure: preparedDenoiser.onFailure,
      denoiserFailureUnsubscribe: null,
      denoiserBypass: preparedDenoiser.bypass,
      denoiserOnStats: preparedDenoiser.onStats,
      clickSuppressor,
      clickSuppressorActive: effectiveClickSuppression(
        request.audioProcessing.noiseSuppression,
        request.audioProcessing.clickSuppression,
        !!denoiser,
      ) && !this.options.androidAudioPath
        ? !!clickSuppressor
        : null,
      // Модель сглаживает короткий фронт мыши/клавиши, и стоящий после неё
      // transient-детектор перестаёт узнавать удар. Поэтому в нейросетевых режимах
      // ловим клик на сыром сигнале, а модель затем дочищает его хвост.
      clickSuppressorBeforeDenoiser: clickSuppressorRunsBeforeDenoiser(
        request.audioProcessing.noiseSuppression,
        !!denoiser,
        !!clickSuppressor,
      ),
      inputNoiseHintsDispose: null,
      sourceNode: source,
      gainNode,
      voiceLeveler,
      limiter,
      analyser,
      preGainAnalyser,
      frontStaging,
      preDenoiserAnalyser,
      fallbackDelay,
      fallbackGain,
      destination: dest,
      noiseSuppressor: preparedDenoiser.active,
      ownVoiceGate,
      comfortNoise: null,
      connected: false,
    }
    } catch (error) {
      // None of these nodes is connected until the capture becomes current.
      // Stopping the raw track releases the device if graph construction fails.
      raw.stop()
      preparedDenoiser.dispose?.()
      clickSuppressor?.disconnect()
      throw error
    }
  }

  private applyMicrophoneTrackEnabled(track: MediaStreamTrack): void {
    track.enabled = !this.muted && this.gateOpen
  }

  private connectCapturedMicrophone(capture: CapturedMicrophone): void {
    const source = capture.sourceNode
    const analyser = capture.analyser
    if (!source || !analyser) {
      capture.connected = true
      return
    }
    if (capture.destination && capture.gainNode) {
      // Clear buffered audio before this capture begins. SmartNet also resets
      // its source clock and tags the new generation to reject stale results.
      capture.denoiser?.port.postMessage({ type: 'RESET' })
      capture.clickSuppressor?.port.postMessage({ type: 'RESET' })
      // В strong/deep transient-детектор идёт первым: DeepFilterNet размывает фронт
      // удара. В остальных режимах оставляем его после шумодава — на чистом фоне.
      let head: AudioNode = source
      // Нормализация уровня — первым звеном: анализатор сырого входа включён в
      // цепь последовательно (висячий отвод движок может не прокачивать), за ним
      // staging-вход. Дальше по цепи уровень останется поднятым/опущенным до
      // makeup-узла после шумодава.
      if (capture.frontStaging) {
        if (capture.preDenoiserAnalyser) {
          source.connect(capture.preDenoiserAnalyser)
          capture.preDenoiserAnalyser.connect(capture.frontStaging.inputNode)
        } else {
          source.connect(capture.frontStaging.inputNode)
        }
        head = capture.frontStaging.inputNode
      }
      if (capture.clickSuppressorBeforeDenoiser && capture.clickSuppressor) {
        head.connect(capture.clickSuppressor)
        head = capture.clickSuppressor
      }
      if (capture.denoiser) {
        head.connect(capture.denoiser)
        head = capture.denoiser
      }
      if (!capture.clickSuppressorBeforeDenoiser && capture.clickSuppressor) {
        head.connect(capture.clickSuppressor)
        head = capture.clickSuppressor
      }
      if (capture.clickSuppressor) {
        capture.inputNoiseHintsDispose = installInputNoiseHints(capture.clickSuppressor)
      }
      // Makeup: вернуть исходный масштаб ДО анализатора уровня/leveler-линейки,
      // чтобы вся остальная цепочка видела сигнал в обычном уровне.
      if (capture.frontStaging) {
        head.connect(capture.frontStaging.outputNode)
        head = capture.frontStaging.outputNode
      }
      if (capture.preGainAnalyser) head.connect(capture.preGainAnalyser)
      if (capture.fallbackDelay && capture.fallbackGain) {
        source.connect(capture.fallbackDelay)
        capture.fallbackDelay.connect(capture.fallbackGain)
        capture.fallbackGain.connect(capture.voiceLeveler?.node ?? capture.gainNode)
        if (capture.preGainAnalyser) capture.fallbackGain.connect(capture.preGainAnalyser)
      }
      if (capture.voiceLeveler) {
        head.connect(capture.voiceLeveler.node)
        head = capture.voiceLeveler.node
      }
      head.connect(capture.gainNode)
      if (capture.limiter) {
        capture.gainNode.connect(capture.limiter)
        capture.limiter.connect(analyser)
      } else {
        capture.gainNode.connect(analyser)
      }
      if (capture.ownVoiceGate) {
        analyser.connect(capture.ownVoiceGate.node)
        capture.ownVoiceGate.node.connect(capture.destination)
      } else {
        analyser.connect(capture.destination)
      }
      // Нейросетевой шумодав режет паузы в ноль, и собеседник слышит это как обрыв
      // связи. Возвращаем каплю фона — после анализатора, чтобы она не попала в
      // индикатор уровня и не поднималась ручным усилением микрофона.
      if (capture.denoiser && !capture.comfortNoise) {
        capture.comfortNoise = createComfortNoise(
          analyser.context,
          capture.destination,
          capture.denoiserMode === 'smartnet' ? 'smartnet' : 'balanced',
        )
      }
    } else {
      // Direct browser capture still needs a local analyser for the speaking
      // indicator, but it must not be rendered back to an output device.
      source.connect(analyser)
    }
    capture.connected = true
  }

  private setActiveMicrophoneCapture(capture: CapturedMicrophone): void {
    this.microphoneCapture = capture
    this.microphoneTrack = capture.track
    this.micRawTrack = capture.rawTrack === capture.track ? null : capture.rawTrack
    this.micDenoiser = capture.denoiser
    this.micSourceNode = capture.sourceNode
    this.micGainNode = capture.gainNode
    this.micVoiceLeveler = capture.voiceLeveler
    this.micFrontStaging = capture.frontStaging ?? null
    this.micPreDenoiserAnalyser = capture.preDenoiserAnalyser ?? null
    this.micLimiter = capture.limiter
    this.micAnalyser = capture.analyser
    this.micDestination = capture.destination
    this.micOwnVoiceGate = capture.ownVoiceGate
    capture.denoiserStatsUnsubscribe = capture.denoiserOnStats?.(stats => {
      if (capture.fallbackDelay && Number.isFinite(stats.playbackDelaySamples)) {
        capture.fallbackDelay.delayTime.value = Math.max(0, Math.min(0.1, stats.playbackDelaySamples! / 48_000))
      }
      // A VAD-only failure is already degraded to the SmartNet head by the
      // worklet. Only a broken model decision reaches 'unavailable', which
      // gets one transparent capture restart; repeated failures stay fail-open.
      if (stats.pauseSuppression === 'unavailable' && !this.pauseGateRestartAttempted && !this.closedByClient) {
        this.pauseGateRestartAttempted = true
        queueMicrotask(() => {
          if (this.closedByClient || this.microphoneCapture !== capture) return
          void this.restartMicrophone(this.options.micId, this.options.audioProcessing).catch(() => {})
        })
      }
    }) ?? null
    capture.denoiserFailureUnsubscribe = capture.denoiserOnFailure?.(
      () => this.handleDenoiserRuntimeFailure(capture),
    ) ?? null
  }

  // Пуст ли захват относительно фильтров, которые интегрирует модель. Модель
  // мертва (smartnetRuntimeDisabled выставлен до вызова), поэтому effective*
  // с denoiserActive=false отдают тумблер: если тумблер просит фильтр, а в
  // захвате его узла нет — захват нужно пересобрать.
  private captureMissesFallbackFilters(capture: CapturedMicrophone): boolean {
    const processing = this.options.audioProcessing
    const wantsClick = effectiveClickSuppression(capture.denoiserMode, processing.clickSuppression, false)
    const wantsGate = effectiveOwnVoiceGate(capture.denoiserMode, processing.ownVoiceOnly, false)
    return (wantsClick && !capture.clickSuppressor) || (wantsGate && !capture.ownVoiceGate)
  }

  // Повторная попытка поднять нейрошумодав после сбоя в рантайме или срыва
  // старта. Транзиентный отказ (overrun под кратковременной нагрузкой, первая
  // загрузка модели дольше бюджета) не должен хоронить «Умное» до конца
  // звонка: собеседник слышал сырые щелчки и дыхание, а пользователь видел
  // лишь мелкую строку в настройках. Бюджет попыток ограничен счётчиком, а
  // успешный захват с живой моделью его сбрасывает (clearDenoiserRecovery в
  // точке подключения захвата) — детерминированно падающая модель в конце
  // концов остаётся в честном браузерном fallback.
  private scheduleDenoiserRecovery(mode: NoiseSuppressionMode): void {
    if (this.closedByClient || this.denoiserRecoveryTimer !== null) return
    if (!isNeuralMode(mode)) return
    if (this.options.audioProcessing.noiseSuppression !== mode) return
    if (this.denoiserRecoveryAttempts >= DENOISER_RECOVERY_MAX_ATTEMPTS) return
    this.denoiserRecoveryMode = mode
    this.denoiserRecoveryTimer = setTimeout(() => {
      this.denoiserRecoveryTimer = null
      const pendingMode = this.denoiserRecoveryMode
      this.denoiserRecoveryMode = null
      if (pendingMode) this.runDenoiserRecovery(pendingMode)
    }, DENOISER_RECOVERY_DELAY_MS)
  }

  private runDenoiserRecovery(mode: NoiseSuppressionMode): void {
    if (this.closedByClient) return
    if (this.options.audioProcessing.noiseSuppression !== mode) return
    // Живой захват уже чистит сам (успешная замена/переподключение) — не
    // дёргаем микрофон лишний раз. Нулевой захват (момент пересборки) —
    // не повод терять попытку: restartMicrophone соберёт его заново.
    if (this.microphoneCapture?.noiseSuppressor === true) return
    this.denoiserRecoveryAttempts++
    if (mode === 'smartnet') {
      this.smartnetRuntimeDisabled = false
      this.pauseGateRestartAttempted = false
    } else {
      this.deepRuntimeDisabled = false
    }
    void this.restartMicrophone(this.options.micId, this.options.audioProcessing).catch(() => {})
  }

  private clearDenoiserRecovery(): void {
    this.denoiserRecoveryAttempts = 0
    this.denoiserRecoveryMode = null
    if (this.denoiserRecoveryTimer !== null) {
      clearTimeout(this.denoiserRecoveryTimer)
      this.denoiserRecoveryTimer = null
    }
  }

  private handleDenoiserRuntimeFailure(capture: CapturedMicrophone): void {
    if (this.microphoneCapture !== capture) return
    const failureRevision = this.microphoneRestartRevision
    const replacementPending = this.microphoneRestartInFlight && this.activeMicrophoneRevision !== failureRevision
    const mode = capture.denoiserMode
    const internalBypass = mode === 'smartnet' && !!capture.denoiserBypass?.()
    if (capture.denoiserFailureHandled && (internalBypass || capture.externalFallbackActive || !capture.fallbackDelay)) return
    if (mode === 'smartnet') {
      if (!replacementPending) this.smartnetRuntimeDisabled = true
    } else if (mode === 'deep') {
      if (this.deepRuntimeDisabled && !replacementPending) return
      if (!replacementPending) this.deepRuntimeDisabled = true
    } else return
    if (!capture.denoiserFailureHandled) {
      capture.denoiserFailureHandled = true
      capture.noiseSuppressor = false
      this.options.onNoiseSuppressor?.(false)
    }
    // Отказ не финальный: по кулдауну попробуем поднять модель снова (бюджет —
    // DENOISER_RECOVERY_MAX_ATTEMPTS за звонок, сброс — при успешном захвате).
    this.scheduleDenoiserRecovery(mode)
    if (mode === 'smartnet' && (internalBypass || (capture.fallbackDelay && capture.fallbackGain))) {
      if (!internalBypass && capture.fallbackGain) {
        capture.externalFallbackActive = true
        capture.denoiser?.disconnect()
        const time = capture.fallbackGain.context.currentTime
        capture.fallbackGain.gain.setValueAtTime(0, time)
        capture.fallbackGain.gain.linearRampToValueAtTime(1, time + 0.003)
      }
      capture.comfortNoise?.stop()
      capture.comfortNoise = null
      // Restore browser NS on this capture, retaining the source clock/track.
      // Keep browser AGC off when the post-denoise leveler already supplies it.
      const constraints = mediaConstraints(undefined, this.options.audioProcessing, false, false)
      if (capture.voiceLeveler) constraints.autoGainControl = false
      let fallbackRestartScheduled = false
      const restartFallbackCapture = () => {
        if (fallbackRestartScheduled || replacementPending
          || this.microphoneCapture !== capture || this.microphoneRestartRevision !== failureRevision) return
        fallbackRestartScheduled = true
        void this.restartMicrophone(this.options.micId, this.options.audioProcessing).catch(() => {})
      }
      void capture.rawTrack.applyConstraints(constraints).then(() => {
        // Некоторые устройства подтверждают applyConstraints, но оставляют NS
        // выключенным. В этом случае in-place fallback не восстанавливает шумодав.
        const settings = capture.rawTrack.getSettings()
        if (constraints.noiseSuppression === true && settings.noiseSuppression === false) {
          restartFallbackCapture()
        }
      }).catch(restartFallbackCapture)
      // Этот захват собирался под модель: подавитель щелчков и гейт «только мой
      // голос» в нём не создавались — их интегрирует именно модель. Без неё они
      // снова по тумблерам, а захват их не содержит. Пересобираем: replaceTrack
      // не рвёт звук, а новый захват строится уже без мёртвой модели
      // (smartnetRuntimeDisabled) — с фильтрами по тумблерам и браузерным NS.
      if (!replacementPending && this.microphoneCapture === capture
        && this.microphoneRestartRevision === failureRevision
        && this.captureMissesFallbackFilters(capture)) {
        restartFallbackCapture()
      }
      return
    }
    // Bypass the failed node immediately, including a processorerror that has
    // stopped rendering entirely. Recapture then restores browser NS and AGC.
    if (capture.sourceNode && capture.gainNode) {
      capture.sourceNode.disconnect()
      capture.clickSuppressor?.disconnect()
      capture.denoiser?.disconnect()
      capture.sourceNode.connect(capture.voiceLeveler?.node ?? capture.gainNode)
    }
    // The outgoing graph can overrun while another neural mode is loading.
    // Preserve its fallback, but do not invalidate or disable the user's
    // newer capture request with that old graph's failure.
    if (!replacementPending) void this.restartMicrophone(this.options.micId, this.options.audioProcessing).catch(() => {})
  }

  private clearActiveMicrophoneCapture(): void {
    this.microphoneCapture = null
    this.microphoneTrack = null
    this.micRawTrack = null
    this.micDenoiser = null
    this.micSourceNode = null
    this.micGainNode = null
    this.micVoiceLeveler = null
    this.micFrontStaging = null
    this.micPreDenoiserAnalyser = null
    this.micLimiter = null
    this.micAnalyser = null
    this.micDestination = null
    this.micOwnVoiceGate = null
  }

  private disposeCapturedMicrophone(capture: CapturedMicrophone): void {
    capture.track.onended = null
    // DeepFilterNet caches one worklet per AudioContext. A capture that was
    // built but never connected may point at the active worklet, so only the
    // owner that actually connected it is allowed to disconnect it.
    capture.denoiserFailureUnsubscribe?.()
    capture.denoiserFailureUnsubscribe = null
    capture.denoiserStatsUnsubscribe?.()
    capture.denoiserStatsUnsubscribe = null
    if (capture.connected) capture.denoiser?.disconnect()
    // «Умное» держит Worker с моделью — его гасим всегда, даже если узел так и не был
    // подключён: рантайм onnx уже поднят и сам не уйдёт.
    capture.denoiserDispose?.()
    capture.denoiserDispose = null
    // Подавитель щелчков создаётся на каждый захват заново, так что отключать его
    // безопасно всегда — в отличие от общего узла DeepFilterNet выше.
    capture.clickSuppressor?.disconnect()
    capture.inputNoiseHintsDispose?.()
    capture.inputNoiseHintsDispose = null
    // Источник комфортного шума зациклен: не остановив его, оставим в контексте
    // вечно играющий узел на каждый пересозданный захват микрофона.
    capture.comfortNoise?.stop()
    capture.comfortNoise = null
    capture.sourceNode?.disconnect()
    capture.gainNode?.disconnect()
    capture.voiceLeveler?.disconnect()
    capture.frontStaging?.disconnect()
    capture.preDenoiserAnalyser?.disconnect()
    capture.limiter?.disconnect()
    capture.analyser?.disconnect()
    capture.preGainAnalyser?.disconnect()
    capture.fallbackDelay?.disconnect()
    capture.fallbackGain?.disconnect()
    capture.ownVoiceGate?.disconnect()
    capture.destination?.disconnect()
    capture.connected = false
    capture.track.stop()
    if (capture.rawTrack !== capture.track) capture.rawTrack.stop()
  }

  private disposeActiveMicrophoneCapture(): void {
    const capture = this.microphoneCapture
    const fallbackTrack = this.microphoneTrack
    this.clearActiveMicrophoneCapture()
    if (capture) this.disposeCapturedMicrophone(capture)
    else fallbackTrack?.stop()
  }

  private async replaceMicrophoneCapture(capture: CapturedMicrophone, revision: number): Promise<boolean> {
    const previousCapture = this.microphoneCapture
    const previousTrack = this.microphoneTrack
    this.applyMicrophoneTrackEnabled(capture.track)
    try {
      await this.microphoneTransceiver?.sender.replaceTrack(capture.track)
    } catch (error) {
      this.disposeCapturedMicrophone(capture)
      throw error
    }

    if (!this.isCurrentMicrophoneRestart(revision)) {
      // This work runs in the same queue as all restart requests, so no newer
      // capture can be touched while restoring the still-active sender track.
      try {
        await this.microphoneTransceiver?.sender.replaceTrack(previousTrack ?? null)
      } catch {
        // A newer queued restart will replace the sender again; a closing peer
        // connection needs no further recovery here.
      }
      this.disposeCapturedMicrophone(capture)
      return false
    }

    // Disconnect the previous owner before wiring the new graph. This matters
    // for DeepFilterNet, whose worklet is cached per AudioContext.
    this.clearActiveMicrophoneCapture()
    if (previousCapture) this.disposeCapturedMicrophone(previousCapture)
    else previousTrack?.stop()
    this.activeMicrophoneRevision = revision
    this.setActiveMicrophoneCapture(capture)
    try {
      this.connectCapturedMicrophone(capture)
    } catch (error) {
      this.disposeActiveMicrophoneCapture()
      throw error
    }
    this.applyMicEnabled()
    capture.track.onended = () => {
      if (this.microphoneCapture !== capture) return
      this.options.onMicError(new Error('Микрофон перестал передавать звук'))
      this.sendMediaState()
    }
    this.options.onNoiseSuppressor?.(capture.noiseSuppressor)
    // Старт шумодава сорвался (не поднялся узел) — это не приговор: повторим
    // попытку по кулдауну (холодная загрузка модели/ассетов, транзиентный сбой
    // ворклета). Живая модель, наоборот, сбрасывает бюджет восстановления.
    if (capture.noiseSuppressor === true) this.clearDenoiserRecovery()
    else if (capture.noiseSuppressor === false) this.scheduleDenoiserRecovery(capture.denoiserMode)
    this.options.onClickSuppressor?.(capture.clickSuppressorActive)
    this.sendMediaState()
    return true
  }

  private stopLocalTrack(source: TarnMediaAudioSource | TarnMediaVideoSource) {
    if (source === 'microphone') {
      this.disposeActiveMicrophoneCapture()
    } else if (source === 'camera') {
      this.cameraTrack?.stop()
      this.cameraTrack = null
    } else if (source === 'screenAudio') {
      this.screenAudioTrack?.stop()
      this.screenAudioTrack = null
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
        const data = message.data as {
          participantId?: string
          protocolVersion?: number
          publish?: boolean
          simulcast?: boolean
          simulcastLayers?: unknown
        }
        if (!data?.participantId || data.protocolVersion !== 1) throw new Error('TarnMedia вернул несовместимый ответ авторизации')
        this.simulcastBudgets = parseSimulcastBudgets(data.simulcastLayers)
        this.selfParticipantId = data.participantId
        this.authenticated = true
        this.sendMediaState()
        // Запускаем опрос уровня уже здесь, а не в onConnected: в режиме VAD
        // гейт открывается по уровню микрофона, а дорожка захвачена ещё до
        // создания WebSocket. Так первые слова не пропадают, пока ждём ICE.
        this.ensureMediaTimers()
        // The server advertises the publish-offer handshake. Older servers do
        // not, and the first offer from them is handled below as before.
        if (data.publish === true) {
          await this.startPublishNegotiation(data.simulcast === true)
        }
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
              && ['microphone', 'camera', 'screen', 'screenAudio'].includes(track.source)
            ))
            .map((track) => [track.mid, track])
        )
        this.reconcileAssignedTracks()
        return
      }
      case 'offer':
        await this.acceptOffer(message.data as RTCSessionDescriptionInit)
        return
      case 'publish_answer':
        await this.acceptPublishAnswer(message.data as RTCSessionDescriptionInit)
        return
      case 'candidate': {
        const pc = this.pc
        if (!pc) return
        try {
          await pc.addIceCandidate(message.data as RTCIceCandidateInit)
        } catch (error) {
          // Устаревший или задвоенный кандидат после перезапуска ICE не повод
          // рвать звонок: рабочая пара уже описана в answer, а следующий
          // кандидат применится штатно.
          this.options.onError(asError(error, 'TarnMedia: не удалось применить ICE-кандидат'))
        }
        return
      }
      case 'error': {
        // SFU сообщает этим событием о сбое обработки одного сообщения (например,
        // отклонённый кандидат). Это предупреждение, а не конец звонка: раньше
        // единственная ошибка сигналинга закрывала работающий разговор.
        const detail = message.data as { message?: string }
        this.options.onError(new Error(detail?.message || 'TarnMedia отклонил сигнал'))
        this.maybeRetryPublishOffer(detail?.message || '')
        return
      }
      default:
        // Прямая совместимость: новое событие от более свежего SFU не должно
        // завершать уже идущий звонок.
        this.options.onError(new Error(`TarnMedia прислал неизвестное событие ${message.event}`))
        return
    }
  }

  private async acceptOffer(offer: RTCSessionDescriptionInit) {
    const pc = this.pc
    if (!pc) throw new Error('PeerConnection TarnMedia не создан')
    if (offer.type !== 'offer' || !offer.sdp) throw new Error('TarnMedia прислал некорректный WebRTC offer')
    if (this.publishMode && !this.publishAnswered) {
      // A server offer during the publish handshake means an ICE restart (or a
      // downstream offer) raced our publish_offer. The SFU is the impolite peer:
      // it never rolls its own offer back. This side yields, answers, and
      // repeats the publish offer once signaling is stable again.
      if (pc.signalingState === 'have-local-offer') {
        await pc.setLocalDescription({ type: 'rollback' })
        this.publishOfferInFlight = false
      }
    }
    await pc.setRemoteDescription({ ...offer, sdp: preferMicrophonePacketDuration(offer.sdp, this.voicePacketDuration) })
    this.reconcileAssignedTracks()
    await this.initializePublishSlots()
    const answer = await pc.createAnswer()
    if (answer.sdp) answer.sdp = preferVoiceQuality(answer.sdp)
    await pc.setLocalDescription(answer)
    this.send('answer', pc.localDescription)
    // Потолок исходящего потока задаётся отдельно от SDP: fmtp описывает пожелание,
    // а реальный битрейт отправителя ограничивает только setParameters.
    await this.applyVoiceBitrate()
    await this.applyScreenEncoding()
    await this.applyCameraEncoding()
    if (this.publishMode && !this.publishAnswered) this.schedulePublishOfferRetry()
  }

  // createPublishSlots makes this client the offerer for its own media. The SFU
  // answers after gathering, and only then sends its downstream offer. This is
  // the only direction in which Chrome actually emits simulcast: the SFU cannot
  // add RID layers to a recvonly offer (see docs/sfu-simulcast.md, Spike 0).
  private async startPublishNegotiation(supportedSimulcast: boolean): Promise<void> {
    const pc = this.pc
    if (!pc || this.publishMode || this.publishSlotsInitialized || this.closedByClient) return
    this.publishMode = true
    // Android WebView does not reliably encode three layers; a single layer is
    // still negotiated through this handshake so the server path stays uniform.
    const simulcast = supportedSimulcast && !this.options.androidAudioPath

    await this.createPublishSlots(simulcast)
    try {
      await this.sendPublishOffer()
    } catch (error) {
      if (!simulcast || this.closedByClient) {
        this.options.onError(asError(error, 'TarnMedia: не удалось отправить publish offer'))
        this.schedulePublishOfferRetry()
        return
      }
      // WebKit/WebView builds that reject sendEncodings must still publish one
      // layer: the call matters more than the layer choice.
      this.options.onError(asError(error, 'TarnMedia: simulcast не поддержан, публикуем один слой'))
      await this.fallbackToSingleLayerPublish()
      await this.sendPublishOffer()
    }
  }

  private async createPublishSlots(simulcast: boolean): Promise<void> {
    const pc = this.pc
    if (!pc) return
    this.microphoneTransceiver = pc.addTransceiver('audio', { direction: 'sendonly' })
    this.cameraTransceiver = this.addPublishVideoTransceiver('camera', simulcast)
    this.screenTransceiver = this.addPublishVideoTransceiver('screen', simulcast)
    this.screenAudioTransceiver = pc.addTransceiver('audio', { direction: 'sendonly' })

    await this.enqueueMicrophoneRestart(async () => {
      if (this.closedByClient) return
      await this.microphoneTransceiver?.sender.replaceTrack(this.microphoneTrack)
    })
    await this.cameraTransceiver?.sender.replaceTrack(this.cameraTrack)
    await this.screenTransceiver?.sender.replaceTrack(this.screenTrack)
    await this.screenAudioTransceiver?.sender.replaceTrack(this.screenAudioTrack)
    this.publishSlotsInitialized = true
  }

  // publish_offer is re-sent after a glare. The transceivers already carry the
  // tracks; only a fresh offer (and the current mids) has to be produced.
  private async sendPublishOffer(): Promise<void> {
    const pc = this.pc
    if (!pc || !this.publishMode || this.publishAnswered || this.closedByClient) return
    if (this.publishOfferInFlight) return
    if (pc.signalingState !== 'stable') {
      this.schedulePublishOfferRetry()
      return
    }
    this.publishOfferInFlight = true
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      const midToSource: Record<string, string> = {}
      const slots: Array<[RTCRtpTransceiver | null, string]> = [
        [this.microphoneTransceiver, 'microphone'],
        [this.cameraTransceiver, 'camera'],
        [this.screenTransceiver, 'screen'],
        [this.screenAudioTransceiver, 'screenAudio'],
      ]
      for (const [transceiver, source] of slots) {
        if (transceiver?.mid) midToSource[transceiver.mid] = source
      }
      this.send('publish_offer', { sdp: pc.localDescription, midToSource })
    } finally {
      this.publishOfferInFlight = false
    }
  }

  // A rejected publish offer (the SFU still had its own offer in flight) is
  // retried once the transport is stable. The budget covers one ICE gathering
  // round; after that the call is reported as broken instead of retrying forever.
  private schedulePublishOfferRetry(delay = PUBLISH_OFFER_RETRY_MS): void {
    if (!this.publishMode || this.publishAnswered || this.closedByClient) return
    if (this.publishOfferRetryTimer) return
    if (this.publishOfferAttempts >= PUBLISH_OFFER_RETRIES) {
      this.options.onError(new Error('TarnMedia не принял publish offer'))
      return
    }
    this.publishOfferAttempts += 1
    this.publishOfferRetryTimer = setTimeout(() => {
      this.publishOfferRetryTimer = null
      const pc = this.pc
      if (!pc || this.publishAnswered || this.closedByClient) return
      if (this.publishOfferInFlight || pc.signalingState !== 'stable') {
        this.schedulePublishOfferRetry()
        return
      }
      void this.sendPublishOffer().catch((error) => {
        this.options.onError(asError(error, 'TarnMedia: не удалось повторить publish offer'))
        this.schedulePublishOfferRetry()
      })
    }, delay)
  }

  // The server could not apply this publish offer because another negotiation
  // was in flight; the offer is safe to repeat and must not end the call.
  private maybeRetryPublishOffer(message: string): void {
    if (!this.publishMode || this.publishAnswered) return
    if (/publish offer|negotiation is in flight/i.test(message)) this.schedulePublishOfferRetry()
  }

  // Last-resort compatibility path: the browser refused the simulcast offer, so
  // the RID transceivers are stopped and replaced by plain sendonly ones.
  private async fallbackToSingleLayerPublish(): Promise<void> {
    const pc = this.pc
    if (!pc || this.closedByClient) return
    try {
      if (pc.signalingState !== 'stable') await pc.setLocalDescription({ type: 'rollback' })
    } catch {
      // The next createOffer still tells whether the transport is usable.
    }
    for (const transceiver of [
      this.microphoneTransceiver,
      this.cameraTransceiver,
      this.screenTransceiver,
      this.screenAudioTransceiver,
    ]) {
      try {
        transceiver?.stop()
      } catch {
        // Already stopped or not supported; the replacement slot is what matters.
      }
    }
    this.microphoneTransceiver = null
    this.cameraTransceiver = null
    this.screenTransceiver = null
    this.screenAudioTransceiver = null
    this.publishSlotsInitialized = false
    this.publishOfferAttempts = 0
    await this.createPublishSlots(false)
  }

  private addPublishVideoTransceiver(
    source: TarnMediaVideoSource,
    simulcast: boolean,
  ): RTCRtpTransceiver {
    const pc = this.pc
    if (!pc) throw new Error('PeerConnection TarnMedia не создан')
    if (simulcast) {
      const encodings = source === 'camera'
        ? cameraSimulcastEncodings(this.simulcastBudgets)
        : screenSimulcastEncodings(screenShareMaxBitrate(this.screenSettings), this.screenSettings.frameRate, this.simulcastBudgets)
      try {
        return pc.addTransceiver('video', { direction: 'sendonly', sendEncodings: encodings })
      } catch {
        // An environment without sendEncodings still publishes one layer: the
        // call matters more than the layer choice.
      }
    }
    return pc.addTransceiver('video', { direction: 'sendonly' })
  }

  private async acceptPublishAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    const pc = this.pc
    if (!pc) throw new Error('PeerConnection TarnMedia не создан')
    if (answer.type !== 'answer' || !answer.sdp) throw new Error('TarnMedia прислал некорректный publish answer')
    // The SFU answer is the remote preference for our own encoder: apply the
    // same voice tuning the legacy answer path applied, to the microphone m-line.
    let sdp = preferMicrophonePacketDuration(answer.sdp, this.voicePacketDuration)
    sdp = preferVoiceQuality(sdp)
    await pc.setRemoteDescription({ ...answer, sdp })
    this.publishAnswered = true
    this.publishOfferAttempts = 0
    if (this.publishOfferRetryTimer) {
      clearTimeout(this.publishOfferRetryTimer)
      this.publishOfferRetryTimer = null
    }
    // Keep the slots bidirectional in preference: the SFU may reuse an m-line
    // for a downlink later, exactly as in the legacy path. The next server
    // offer then gets a sendrecv answer instead of sendonly.
    for (const transceiver of [
      this.microphoneTransceiver,
      this.cameraTransceiver,
      this.screenTransceiver,
      this.screenAudioTransceiver,
    ]) {
      if (transceiver) transceiver.direction = 'sendrecv'
    }
    await this.applyVoiceBitrate()
    await this.applyScreenEncoding()
    await this.applyCameraEncoding()
    this.sendMediaState()
  }

  private async applyCameraEncoding(): Promise<void> {
    const sender = this.cameraTransceiver?.sender
    if (!sender || !this.cameraTrack) return
    try {
      const params = sender.getParameters()
      if (!params.encodings?.length) params.encodings = [{}]
      for (const encoding of params.encodings) {
        const limit = this.publishMode && encoding.rid
          ? cameraSimulcastLimit(encoding.rid, this.simulcastBudgets)
          : undefined
        encoding.maxBitrate = limit?.bitrate ?? CAMERA_BITRATE
        encoding.maxFramerate = limit?.framerate ?? CAMERA_MAX_FRAMERATE
      }
      await sender.setParameters(params)
    } catch {
      // Browser refuses tuning — capture constraints remain the fallback.
    }
  }

  private async applyScreenEncoding(): Promise<void> {
    const sender = this.screenTransceiver?.sender
    if (!sender || !this.screenTrack) return
    try {
      const params = sender.getParameters()
      if (!params.encodings?.length) params.encodings = [{}]
      const maxBitrate = screenShareMaxBitrate(this.screenSettings)
      for (const encoding of params.encodings) {
        // The middle screen layer stays readable in text while costing half the
        // uplink of the full one.
        const middle = this.publishMode && encoding.rid === 'h'
        const middleBudget = this.simulcastBudgets.h ?? SIMULCAST_BITRATES.h
        encoding.maxBitrate = middle
          ? Math.min(middleBudget, Math.max(1, Math.round(maxBitrate / 2)))
          : maxBitrate
        encoding.maxFramerate = this.screenSettings.frameRate
      }
      await sender.setParameters(params)
    } catch {
      // Capture constraints still apply if this browser cannot tune the sender.
    }
  }

  // Потолок для микрофонной дорожки. Вызывается после каждого answer: Pion может
  // пересобрать трансиверы, и параметры отправителя сбрасываются к умолчанию.
  private async applyVoiceBitrate(): Promise<void> {
    const sender = this.microphoneTransceiver?.sender
    if (!sender) return
    try {
      const params = sender.getParameters()
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}]
      let changed = false
      for (const encoding of params.encodings) {
        if (encoding.maxBitrate !== VOICE_BITRATE) {
          encoding.maxBitrate = VOICE_BITRATE
          changed = true
        }
      }
      if (changed) await sender.setParameters(params)
    } catch {
      // Старый или упрямый браузер: останемся на его умолчании, звонок важнее.
    }
  }

  private async initializePublishSlots() {
    if (this.publishSlotsInitialized) return
    const pc = this.pc
    if (!pc) return
    const transceivers = pc.getTransceivers()
    // Порядок m-линий задаёт сервер (см. join в internal/sfu/server.go): микрофон,
    // камера, экран, звук экрана. Звук экрана идёт последним и может отсутствовать —
    // тогда сервер старее клиента, и делиться звуком просто не с кем. Видеослотов
    // тоже может оказаться меньше: звонок существует ради звука, поэтому публикуем
    // то, что предложено, а не рвём соединение из-за нехватки камеры с экраном.
    const audio = transceivers.filter((item) => item.receiver.track.kind === 'audio')
    const video = transceivers.filter((item) => item.receiver.track.kind === 'video').slice(0, 2)
    if (audio.length === 0) throw new Error('TarnMedia не предоставил слот микрофона')
    if (video.length < 2) this.options.onError(new Error('TarnMedia не предоставил слоты камеры и экрана'))

    this.microphoneTransceiver = audio[0]
    this.cameraTransceiver = video[0] ?? null
    this.screenTransceiver = video[1] ?? null
    this.screenAudioTransceiver = audio[1] ?? null
    // Pion may reuse these transceivers when it later forwards another
    // participant's track. Keep the browser preference bidirectional: against
    // the initial server recvonly offer the answer is still sendonly, while a
    // later sendrecv offer can turn the same m-line into a real downlink.
    for (const transceiver of [...audio, ...video]) transceiver.direction = 'sendrecv'
    await this.enqueueMicrophoneRestart(async () => {
      if (this.closedByClient) return
      // Use the same queue as capture replacement: an offer arriving while a
      // device/filter restart is pending must attach whichever track is current
      // at this point, never race its sender.replaceTrack call.
      await audio[0].sender.replaceTrack(this.microphoneTrack)
    })
    await this.cameraTransceiver?.sender.replaceTrack(this.cameraTrack)
    await this.screenTransceiver?.sender.replaceTrack(this.screenTrack)
    await this.screenAudioTransceiver?.sender.replaceTrack(this.screenAudioTrack)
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
    if (source !== 'microphone' && source !== 'camera' && source !== 'screen' && source !== 'screenAudio') return null
    return { mid, trackId, participantId: parts.join(':'), source }
  }

  private reconcileAssignedTracks() {
    for (const [mid, entry] of this.remoteAudioTracks) {
      const assignment = this.trackAssignments.get(mid)
      if (!assignment || assignment.participantId !== entry.participantId || assignment.source !== entry.source) {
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
    if ((assignment.source === 'microphone' || assignment.source === 'screenAudio') && track.kind === 'audio') {
      const existing = this.remoteAudioTracks.get(mid)
      if (existing?.participantId === assignment.participantId && existing.mediaTrack === track) return
      this.addRemoteAudio(mid, assignment.participantId, track, assignment.source)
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
    const adapter = new BrowserMediaTrack(track, assignment.source === 'screen'
      ? (attached) => this.setScreenWatching(assignment.participantId, attached)
      : undefined)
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

  private addRemoteAudio(
    key: string,
    participantId: string,
    track: MediaStreamTrack,
    source: TarnMediaAudioSource = 'microphone'
  ) {
    this.removeRemoteAudio(key)
    const stream = new MediaStream([track])
    const entry: RemoteAudio = {
      participantId,
      source,
      mediaTrack: track,
      element: null,
      sourceNode: null,
      analyser: null,
      gain: null,
      silentGain: null,
      boosted: false,
      boostLimiter: null,
      boostTarget: 1,
      boostFloor: 0,
      previousAudioEnergy: null,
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
        entry.gain.gain.value = 0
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
      element.muted = true
      element.autoplay = true
      element.setAttribute('playsinline', '')
      element.srcObject = stream
      this.options.audioContainer?.appendChild(element)
      entry.element = element
      this.applyOutputDevice(element)
    }

    this.remoteAudioTracks.set(key, entry)
    this.applyRemoteAudioVolume(entry)
    void entry.element?.play().catch(() => {})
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
    entry.boostLimiter?.disconnect()
    this.remoteAudioTracks.delete(key)
  }

  private getAudioContext(): AudioContext | null {
    if (this.closedByClient) return null
    if (this.audioContext) return this.audioContext
    try {
      // 48 кГц ждёт весь граф микрофона, включая передискретизацию под модель.
      this.audioContext = new AudioContext({ sampleRate: 48000 })
      return this.audioContext
    } catch {
      return null
    }
  }

  // Графу микрофона нужна ровно 48 кГц: хопы и окна обеих моделей посчитаны в
  // отсчётах на 48 кГц, а не-48кГц контекст createSmartNetNode возвращает null
  // — и звонок тихо уходит в браузерный fallback без шумодава («щелчки слышно
  // всегда»). Общий контекст транспорта обычно и так 48 кГц; если браузер не
  // дал запрошенную частоту, для микрофона заводим отдельный контекст — вторая
  // попытка в том же браузере нередко даёт ровно 48000 (другой вывод).
  private getMicGraphContext(): AudioContext | null {
    const ctx = this.getAudioContext()
    if (!ctx || ctx.sampleRate === 48_000) return ctx
    if (this.micGraphContext) return this.micGraphContext
    try {
      this.micGraphContext = new AudioContext({ sampleRate: 48_000 })
    } catch {
      return ctx
    }
    return this.micGraphContext
  }

  // Усилитель поднимается по требованию и один раз. Возвращает false, если графа нет
  // (мобильный путь) или браузер не дал узлов — тогда громкость остаётся в пределах
  // ста процентов, а не пропадает.
  private ensureBoostPath(entry: RemoteAudio): boolean {
    const context = this.options.androidAudioPath ? null : this.getAudioContext()
    if (!context || !entry.analyser) return false
    if (!this.ensureContextOutput(context)) return false
    if (entry.gain) return true
    try {
      // Звук идёт прямо в выход контекста, а не возвращается в <audio> потоком из
      // MediaStreamDestination: тот путь на живом звонке молчал. Здесь же играет тот
      // самый узел, которым уже пользуется режим webAudioMix.
      const gain = context.createGain()
      gain.gain.value = 0
      // Лимитер тот же, что страхует микрофон: на +12 дБ громкий собеседник иначе
      // упёрся бы в потолок и затрещал, а усиление нужно как раз тем, кто говорит
      // тихо и неровно.
      const limiter = configureVoiceLimiter(context.createDynamicsCompressor())
      entry.analyser.connect(gain)
      gain.connect(limiter)
      limiter.connect(context.destination)
      entry.gain = gain
      entry.boostLimiter = limiter
      return true
    } catch {
      return false
    }
  }

  // Keep the amplified branch silent until it reaches the selected output.
  // Serialize sink changes: a slower earlier request must not undo a newer one.
  private ensureContextOutput(context: AudioContext): boolean {
    const deviceId = this.options.speakerId || ''
    if (!this.contextOutputRequest && this.contextOutputDevice === deviceId) return true
    if (this.contextOutputRequest?.deviceId === deviceId || this.contextOutputFailed === deviceId) return false
    const target = context as AudioContext & { setSinkId?: (id: string) => Promise<void> }
    if (typeof target.setSinkId !== 'function') {
      if (deviceId) return false
      this.contextOutputDevice = ''
      return true
    }
    const revision = ++this.contextOutputRevision
    const promise = this.contextOutputQueue.then(async () => {
      if (this.closedByClient || context !== this.audioContext || revision !== this.contextOutputRevision) return
      try {
        await target.setSinkId!(deviceId)
        this.contextOutputDevice = deviceId
        this.contextOutputFailed = null
      } catch {
        this.contextOutputDevice = null
        this.contextOutputFailed = deviceId
      }
      if (this.closedByClient || context !== this.audioContext || revision !== this.contextOutputRevision) return
      this.contextOutputRequest = null
      for (const entry of this.remoteAudioTracks.values()) this.applyRemoteAudioVolume(entry)
    })
    this.contextOutputRequest = { deviceId, promise }
    this.contextOutputQueue = promise
    return false
  }

  // Усиление ведётся по голосу, а не по постоянному уровню: комфортный шум, который
  // отправитель подмешивает в паузы, при 300 % стал бы слышен как шипение. Поэтому в
  // паузе усиление опускается до единицы, а на речи поднимается до запрошенного.
  //
  // Порог берётся от собственного фона собеседника (медленно ползущий минимум), а не
  // от абсолютного уровня: у каждого своя комната и свой микрофон.
  private startBoostGate(): void {
    if (this.boostTimer) return
    this.boostTimer = setInterval(() => this.updateBoostGates(), 25)
  }

  private updateBoostGates(): void {
    let active = false
    for (const entry of this.remoteAudioTracks.values()) {
      if (!entry.boosted || !entry.gain || !entry.analyser) continue
      active = true
      const level = this.analyserLevel(entry.analyser)
      // Фон опускается быстро и поднимается медленно, поэтому речь его не утягивает.
      entry.boostFloor = level < entry.boostFloor || entry.boostFloor === 0
        ? level
        : entry.boostFloor * 0.9995 + level * 0.0005
      const speaking = level > Math.max(entry.boostFloor * 4, 0.0008)
      const target = speaking ? entry.boostTarget : 1
      const context = entry.gain.context
      // Быстро вверх, медленно вниз: рвать начало слова нельзя, а хвост фразы можно
      // отпускать не спеша — это и прячет саму работу гейта.
      entry.gain.gain.setTargetAtTime(target, context.currentTime, speaking ? 0.02 : 0.30)
    }
    if (!active && this.boostTimer) {
      clearInterval(this.boostTimer)
      this.boostTimer = null
    }
  }

  private setScreenWatching(participantId: string, watching: boolean) {
    if (watching) this.watchedScreenParticipants.add(participantId)
    else this.watchedScreenParticipants.delete(participantId)
    for (const entry of this.remoteAudioTracks.values()) {
      if (entry.participantId === participantId && entry.source === 'screenAudio') this.applyRemoteAudioVolume(entry)
    }
  }

  private applyRemoteAudioVolume(entry: RemoteAudio) {
    const username = this.participants.get(entry.participantId)?.username ?? ''
    const duck = this.feedbackDucked ? FEEDBACK_DUCK_GAIN : 1
    // Звук экрана включается вместе с просмотром, независимо от микрофона автора.
    const muted = this.deafened || (entry.source === 'screenAudio' && !this.watchedScreenParticipants.has(entry.participantId))
    const wanted = muted ? 0 : clampUserVolume(this.options.getParticipantVolume(username)) * duck
    // Выше единицы элемент не умеет: у HTMLMediaElement.volume потолок ровно 1. Для
    // этого и только для этого звук перекладывается на путь через Web Audio, где
    // усиливает узел. Обычная громкость играет прямо из дорожки, как раньше, —
    // сломать звонок «заодно» этот код не может, потому что в него не заходит.
    const boost = entry.element !== null && wanted > 1 && this.ensureBoostPath(entry)
    entry.boosted = boost
    const mix = this.options.webAudioMix && entry.gain !== null && this.audioContext !== null
      && this.ensureContextOutput(this.audioContext)
    const settings = remoteVolumeSettings(wanted, boost || mix, muted)
    if (entry.element) {
      // Во время усиления элемент замолкает, иначе звук шёл бы двумя путями сразу.
      entry.element.muted = settings.elementMuted
      entry.element.volume = settings.elementVolume
    }
    entry.boostTarget = settings.gain
    if (entry.gain) {
      // В паузе усиление снимается до единицы — там нечего усиливать, кроме шума.
      // Ведёт его отдельный таймер; здесь ставим значение только когда усиления нет,
      // чтобы не спорить с ним за один и тот же параметр.
      if (!boost) {
        entry.gain.gain.cancelScheduledValues(entry.gain.context.currentTime)
        entry.gain.gain.value = settings.gain
      }
    }
    if (boost) this.startBoostGate()
  }

  private applyOutputDevice(element: HTMLAudioElement | null) {
    if (!element) return
    const output = element as HTMLMediaElement & { setSinkId?: (deviceId: string) => Promise<void> }
    output.setSinkId?.(this.options.speakerId || '').catch(() => {})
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
    const micTrack = this.microphoneTrack
    this.send('state', {
      // Keep the UI mute state tied to an explicit user mute or an unavailable
      // microphone. PTT/VAD closing the gate is represented separately.
      micMuted: this.muted || !micTrack || micTrack.readyState !== 'live',
      micTransmitting: Boolean(
        micTrack
        && micTrack.readyState === 'live'
        && micTrack.enabled
        && !this.muted
        && this.gateOpen,
      ),
      cameraOn: Boolean(this.cameraTrack && this.cameraTrack.readyState === 'live'),
      screenOn: Boolean(this.screenTrack && this.screenTrack.readyState === 'live')
    })
  }

  private send(event: string, data: unknown) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    if (event !== 'authenticate' && !this.authenticated) return
    this.ws.send(JSON.stringify({ event, data }))
  }

  // Раньше до первого connected здесь был мгновенный rejectConnect: мол,
  // «перезапуска ICE не от кого». Это не так — SFU перезапускает ICE через
  // 3 с и может отложить попытку, пока идёт переговорировка. Один failed на
  // старте живёт по тем же правилам, что и failed во время звонка: сторож
  // даёт пути вернуться, а connect() отклоняется только если путь не вернулся
  // за окно. Иначе клиент закрывался раньше, чем сервер успевал предложить
  // перезапуск, — стратегии двух сторон расходились.
  private handleIceConnectionState() {
    if (this.pc?.iceConnectionState !== 'failed') return
    this.startDisconnectWatchdog()
  }

  private handleConnectionState() {
    const state = this.pc?.connectionState
    if (state === 'connected') {
      if (this.disconnectTimer) clearTimeout(this.disconnectTimer)
      this.disconnectTimer = null
      if (this.lostQualityTimer) clearTimeout(this.lostQualityTimer)
      this.lostQualityTimer = null
      // Если «Связь потеряна» уже дошла до UI, снимаем её сразу, а не ждём
      // очередного замера статистики (раз в 2 с).
      if (this.lostQualityReported) {
        this.lostQualityReported = false
        this.options.onStats({ ping: null, quality: 'unknown' })
      }
      if (!this.connected) {
        this.connected = true
        this.resolveConnect()
        this.options.onConnected()
        this.ensureMediaTimers()
      }
      return
    }
    if (state === 'disconnected' || state === 'failed') {
      this.startDisconnectWatchdog()
      return
    }
    if (state === 'closed') {
      this.notifyDisconnected(new Error('TarnMedia WebRTC: closed'))
    }
  }

  // Оборванный путь не завершает звонок сам по себе: SFU пытается перезапустить
  // ICE, а здесь лишь идёт окно ожидания. Та же логика нужна и обработчику
  // iceConnectionState, иначе один failed обходил бы окно стороной.
  private startDisconnectWatchdog() {
    if (this.disconnectTimer) return
    // Гистерезис: короткий disconnected не должен мигать «Связь потеряна».
    // Сторож всё равно работает — через окно он завершит разговор, если путь
    // действительно не вернулся.
    if (!this.lostQualityTimer && !this.lostQualityReported) {
      this.lostQualityTimer = setTimeout(() => {
        this.lostQualityTimer = null
        if (this.pc?.connectionState === 'connected') return
        this.lostQualityReported = true
        this.options.onStats({ ping: null, quality: 'lost' })
      }, LOST_QUALITY_DELAY_MS)
    }
    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null
      // Состояние могло восстановиться, пока шло окно: тогда звонок уже жив
      // и закрывать его по устаревшему решению нельзя.
      const current = this.pc?.connectionState
      if (current === 'connected') return
      const error = new Error(current === 'failed'
        ? `TarnMedia WebRTC: failed${this.reportedPath ? ` (путь ${this.reportedPath})` : ''}`
        : `Связь с TarnMedia потеряна${this.reportedPath ? ` (путь ${this.reportedPath})` : ''}`)
      // Если соединение так и не установилось, промис connect() должен
      // завершиться отказом, а не висеть до таймаута.
      if (this.connected) this.notifyDisconnected(error)
      else this.rejectConnect(error)
    }, DISCONNECTED_GRACE_MS)
  }

  private ensureMediaTimers() {
    if (!this.statsTimer) this.statsTimer = setInterval(() => { void this.collectStats() }, 2000)
    if (!this.speakingTimer) this.speakingTimer = setInterval(() => { void this.collectSpeaking() }, 120)
    if (!this.stateTimer) this.stateTimer = setInterval(() => this.sendMediaState(), 2000)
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
      let selectedLocalId = ''
      let selectedRemoteId = ''
      report.forEach((stat) => {
        const value = stat as RTCStats & {
          type: string
          nominated?: boolean
          selected?: boolean
          state?: string
          currentRoundTripTime?: number
          packetsReceived?: number
          packetsLost?: number
          localCandidateId?: string
          remoteCandidateId?: string
        }
        if (
          value.type === 'candidate-pair'
          && (value.nominated || value.selected)
          && value.state === 'succeeded'
          && typeof value.currentRoundTripTime === 'number'
        ) rtt = value.currentRoundTripTime * 1000
        if (value.type === 'candidate-pair' && (value.nominated || value.selected)) {
          selectedLocalId = value.localCandidateId ?? selectedLocalId
          selectedRemoteId = value.remoteCandidateId ?? selectedRemoteId
        }
        if (value.type === 'inbound-rtp') {
          received += value.packetsReceived ?? 0
          lost += Math.max(0, value.packetsLost ?? 0)
        }
      })

      // Путь, который выбрал ICE: тип локального кандидата и транспорт. Relay
      // означает, что соединение идёт через TURN; srflx или host — напрямую
      // с SFU. Разница между ними и есть ответ на вопрос «что режет сеть».
      let path = ''
      if (selectedLocalId) {
        report.forEach((stat) => {
          const value = stat as RTCStats & { type: string; id?: string; candidateType?: string; protocol?: string }
          if (value.type !== 'local-candidate' || value.id !== selectedLocalId) return
          path = `${value.candidateType ?? 'unknown'}/${value.protocol ?? 'unknown'}`
        })
      }
      if (path && path !== this.reportedPath) {
        this.reportedPath = path
        console.info(`TarnMedia: выбран путь ${path}`)
      }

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
      this.options.onStats({ ping, quality, path: path || undefined })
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
    let level: number | null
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
    const level = readAnalyserRms(analyser)
    const preGainAnalyser = this.microphoneCapture?.preGainAnalyser
    const preGainRms = preGainAnalyser ? readAnalyserRms(preGainAnalyser) : undefined
    const now = performance.now()
    this.lastLocalLevel = level
    this.options.onLocalLevel?.(level)
    // Нормализация перед шумодавом питается СЫРЫМ уровнем (до staging) —
    // иначе петля обратной связи сама себя подвела бы к целевому уровню и
    // перестала бы видеть, насколько тихий микрофон на самом деле.
    if (this.micFrontStaging && this.micPreDenoiserAnalyser) {
      this.micFrontStaging.update(readAnalyserRms(this.micPreDenoiserAnalyser), now)
    }
    this.micVoiceLeveler?.update(level, this.micGain, now, preGainRms)
    this.microphoneCapture?.comfortNoise?.update(preGainRms ?? level, now)
    // Гейт «только мой голос» кормим из этого же опроса: спектр берём отдельным чтением
    // и только когда гейт включён — лишние 256 байт каждые 25 мс никому не нужны.
    const ownVoiceGate = this.micOwnVoiceGate
    if (ownVoiceGate) {
      const bins = new Uint8Array(analyser.frequencyBinCount)
      analyser.getByteFrequencyData(bins)
      const binHz = analyser.context.sampleRate / analyser.fftSize
      ownVoiceGate.update({ level, brightness: spectralBrightness(bins, binHz) }, now)
    }
    const me = this.participants.get(this.selfParticipantId)?.username
    if (me && selfIsSpeaking(level, this.muted, this.gateOpen, this.floorFor(me).update(level, now))) {
      // The mic meter runs four times more often than the React speaking
      // update. Remember a short peak here so it cannot disappear between two
      // UI samples.
      this.speakingUntil.set(me, now + SPEAKING_HOLD_MS)
    }
    if (this.transmitMode === 'vad') {
      // Порог с «хвостом» (hangover), чтобы гейт не дрожал в паузах между словами.
      if (level >= this.vadThreshold) this.vadHangoverUntil = now + 320
      this.recomputeGate()
    }
  }

  private floorFor(username: string): SpeakingFloor {
    let floor = this.speakingFloors.get(username)
    if (!floor) {
      floor = new SpeakingFloor()
      this.speakingFloors.set(username, floor)
    }
    return floor
  }

  private analyserLevel(analyser: AnalyserNode): number {
    return readAnalyserRms(analyser)
  }

  private async readLocalSpeakingLevel(): Promise<number | null> {
    const pc = this.pc
    if (!pc || pc.connectionState !== 'connected') return null
    const sender = this.microphoneTransceiver?.sender
      ?? pc.getSenders().find((candidate) => candidate.track === this.microphoneTrack)
    if (!sender?.track) return null
    const sample = readAudioStatsLevel(
      await sender.getStats(),
      LOCAL_SPEAKING_STATS,
      this.previousLocalSpeakingEnergy,
    )
    if (sample.snapshot) this.previousLocalSpeakingEnergy = sample.snapshot
    return sample.level
  }

  private async readRemoteSpeakingLevel(entry: RemoteAudio): Promise<number | null> {
    const pc = this.pc
    if (!pc || pc.connectionState !== 'connected') return null
    const receiver = pc.getReceivers().find((candidate) => candidate.track === entry.mediaTrack)
    if (!receiver) return null
    const sample = readAudioStatsLevel(
      await receiver.getStats(),
      REMOTE_SPEAKING_STATS,
      entry.previousAudioEnergy,
    )
    if (sample.snapshot) entry.previousAudioEnergy = sample.snapshot
    return sample.level
  }

  private async collectSpeaking() {
    if (this.speakingSampleInFlight) return
    this.speakingSampleInFlight = true
    try {
      const detected = new Set<string>()
      const remoteStats: Array<Promise<{
        key: string
        entry: RemoteAudio
        username: string
        level: number | null
      }>> = []

      for (const [key, entry] of this.remoteAudioTracks) {
        // Звук демонстрации громкий и непрерывный: считать его речью значит
        // зажечь обводку «говорит» на всё время показа фильма или игры.
        if (entry.source === 'screenAudio') continue
        const participant = this.participants.get(entry.participantId)
        if (!participant || participant.micMuted) {
          if (participant) this.speakingUntil.delete(participant.username)
          continue
        }
        if (entry.analyser) {
          const level = this.analyserLevel(entry.analyser)
          // Проверяем принадлежность дорожки и mute после общего await ниже:
          // участник мог выйти или отключить микрофон, пока читался getStats.
          remoteStats.push(Promise.resolve({ key, entry, username: participant.username, level }))
          continue
        }
        // Android deliberately has no parallel Web Audio graph because it
        // breaks the platform echo canceller. Receiver stats provide the same
        // level without rendering or rerouting a second copy of the sound.
        remoteStats.push(
          this.readRemoteSpeakingLevel(entry)
            .then((level) => ({ key, entry, username: participant.username, level }))
            .catch(() => ({ key, entry, username: participant.username, level: null })),
        )
      }

      const me = this.participants.get(this.selfParticipantId)?.username
      const localStats = !this.micAnalyser && me && !this.muted && this.gateOpen
        ? this.readLocalSpeakingLevel().catch(() => null)
        : Promise.resolve<number | null>(null)
      const [localStatsLevel, remoteStatsLevels] = await Promise.all([
        localStats,
        Promise.all(remoteStats),
      ])
      if (this.closedByClient) return

      let localLevel = this.micAnalyser ? this.lastLocalLevel : 0
      if (localStatsLevel !== null) {
        localLevel = localStatsLevel
        this.lastLocalLevel = localStatsLevel
        this.options.onLocalLevel?.(localStatsLevel)
        // Без Web Audio collectLocalLevel не обновляет фон микрофона.
        // Путь через stats должен подстраивать тот же порог по свежим замерам.
        if (me) this.floorFor(me).update(localStatsLevel, performance.now())
      }
      // Себя добавляем отдельно: собственного голоса среди remoteAudioTracks
      // нет по определению. Порог берём готовый: фон уже обновлён в collectLocalLevel,
      // который для того же микрофона опрашивается вчетверо чаще.
      if (me && selfIsSpeaking(localLevel, this.muted, this.gateOpen, this.floorFor(me).current())) {
        detected.add(me)
      }

      for (const result of remoteStatsLevels) {
        const currentEntry = this.remoteAudioTracks.get(result.key)
        const participant = this.participants.get(result.entry.participantId)
        if (
          currentEntry !== result.entry
          || !participant
          || participant.username !== result.username
          || participant.micMuted
        ) {
          continue
        }
        if (
          result.level !== null
          && result.level > this.floorFor(result.username).update(result.level, performance.now())
        ) {
          detected.add(result.username)
        }
      }

      const currentUsernames = new Set<string>()
      for (const participant of this.participants.values()) {
        currentUsernames.add(participant.username)
        if (participant.micMuted) this.speakingUntil.delete(participant.username)
      }
      for (const username of this.speakingUntil.keys()) {
        if (!currentUsernames.has(username)) this.speakingUntil.delete(username)
      }
      for (const username of this.speakingFloors.keys()) {
        // Ушедший участник может вернуться с другого устройства и другим микрофоном —
        // накопленную оценку его фона держать незачем.
        if (!currentUsernames.has(username)) this.speakingFloors.delete(username)
      }
      // Mute/PTT must turn our own outline off immediately; the visual
      // hangover is only for natural pauses in an audible phrase.
      if (me && (this.muted || !this.gateOpen)) this.speakingUntil.delete(me)

      const speaking = speakingWithHold(detected, this.speakingUntil, performance.now())
      if (!sameSet(speaking, this.lastSpeaking)) {
        this.lastSpeaking = speaking
        this.options.onSpeaking(speaking)
      }
    } finally {
      this.speakingSampleInFlight = false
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
    if (this.lostQualityTimer) clearTimeout(this.lostQualityTimer)
    if (this.statsTimer) clearInterval(this.statsTimer)
    if (this.speakingTimer) clearInterval(this.speakingTimer)
    if (this.localLevelTimer) clearInterval(this.localLevelTimer)
    if (this.stateTimer) clearInterval(this.stateTimer)
    if (this.feedbackTimer) clearInterval(this.feedbackTimer)
    if (this.publishOfferRetryTimer) clearTimeout(this.publishOfferRetryTimer)
    if (this.denoiserRecoveryTimer) clearTimeout(this.denoiserRecoveryTimer)
    this.connectTimer = null
    this.disconnectTimer = null
    this.lostQualityTimer = null
    this.lostQualityReported = false
    this.statsTimer = null
    this.speakingTimer = null
    this.localLevelTimer = null
    this.stateTimer = null
    this.lastLocalLevel = 0
    this.feedbackTimer = null
    this.publishOfferRetryTimer = null
    this.denoiserRecoveryTimer = null
    this.denoiserRecoveryMode = null
  }
}

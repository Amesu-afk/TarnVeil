import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/net/api'
import { whenNativeCallAudioReady } from '../lib/audio/nativeCallAudio'
import {
  TarnMediaTransport,
  type AttachableMediaTrack,
  type TarnMediaParticipant,
  type TarnMediaSession,
  type TarnMediaTransmitMode,
  type TarnMediaVideo,
} from '../lib/net/tarnMediaTransport'
import { clampUserVolume, type NoiseSuppressionMode } from '../lib/audio/audioTuning'
import {
  microphoneIssueFromError,
  type MicrophoneIssue,
} from '../lib/audio/microphoneIssue'
import { isMobileAudioPath } from '../lib/platform/mobileAudio'
import type { ScreenShareSettings } from '../lib/screenShare'

export type { NoiseSuppressionMode }
export type { MicrophoneIssue }

const MOBILE_AUDIO_PATH = isMobileAudioPath()

export interface CallVideo {
  id: string
  identity: string
  source: 'camera' | 'screen'
  isLocal: boolean
  track: AttachableMediaTrack
}

export type VoiceConnectionQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'

export interface CallParticipant {
  identity: string
  username: string
  name: string
  avatarUrl: string | null
  isLocal: boolean
  micMuted: boolean
}

export interface AudioProcessing {
  echoCancellation: boolean
  // Один режим на всё шумоподавление: нейросетевые ('smartnet', 'deep') ЗАМЕНЯЮТ
  // 'browser', а не дополняют его — подробности в audioTuning.
  noiseSuppression: NoiseSuppressionMode
  autoGainControl: boolean
  // Гейт «только мой голос»: приглушает разговоры вокруг, пока молчишь сам.
  ownVoiceOnly: boolean
  // Подавитель щелчков: стук клавиш и клики мыши.
  clickSuppression: boolean
}

export type VoiceInputMode = 'voice' | 'ptt'

export interface VoiceTuning {
  inputMode: VoiceInputMode
  vadThreshold: number
  micGain: number
  pttKey: string
}

export const DEFAULT_VOICE_TUNING: VoiceTuning = {
  inputMode: 'voice',
  // Порог активации по умолчанию 12% (RMS 0.03): дыхание и комнатный фон в
  // паузах не уходят собеседнику даже при полностью открытом режиме передачи.
  // Уровень рядом с порогом индикации говорящего (SPEAKING_RMS 0.035): тихая
  // речь с hangover 320 мс проходит, фон — нет. Существующие пользователи
  // переносятся миграцией в readVoiceTuning (флаг voiceTuning.vadDefault12).
  vadThreshold: 12,
  micGain: 100,
  pttKey: 'Space',
}
function vadThresholdToRms(percent: number): number {
  return (Math.max(0, Math.min(100, percent)) / 100) * 0.25
}

// Сколько ждать перед очередной попыткой восстановить звук. Обрыв часто длится
// дольше трёх секунд — тоннель, переключение Wi-Fi/LTE, сон ноутбука, — поэтому
// попыток десять и пауза растёт: суммарно около двух минут. За это время
// сервер успевает вернуть участника в канал (VOICE_RECONNECT_GRACE_MS), а
// человек не вылетает из звонка после первого же неудачного захода.
//
// Первая пауза — две секунды: к этому моменту SFU уже попробовал перезапустить
// ICE (tarnmedia: три попытки с интервалом в три секунды), и если путь не
// вернулся, то быстрее вернуться новым соединением с новыми credentials.
const RECONNECT_DELAYS_MS = [2_000, 5_000, 8_000, 12_000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000]

// Ранний отказ (до первого onConnected) раньше был приговором: everConnected
// ещё false, значит scheduleReconnect не вызывался вовсе, а onConnectError
// показывал alert и вешал трубку. Между тем SFU перезапускает ICE через 3 с
// и может отложить попытку на время переговорировки, так что одиночный failed
// на старте — обычный transient. Даём ему короткий бюджет повторов; явная
// ошибка сессии (403, неподдерживаемый бэкенд) всё равно всплывёт через
// onConnectError, когда исчерпается общий бюджет scheduleReconnect, а не
// мгновенным alert'ом.
const MAX_EARLY_CONNECT_RETRIES = 2

// 403 на медиа-сессию — это не «сервер недоступен», а «участие в звонке отозвали».
// Отличаем по статусу ответа, а не по тексту: текст сервера может меняться.
function isForbidden(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 403
}

function reconnectDelay(attempt: number): number {
  const base = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]
  // Первая попытка — ровно через две секунды (RECONNECT_DELAYS_MS[0]): короткий
  // провал лечится быстро и предсказуемо, а сумма 8 с окна transports + 2 с этой
  // паузы + время нового connect укладывается в CALL_RECONNECT_GRACE_MS (15 с).
  // Дальше пауза разбрасывается, чтобы после перезапуска сервера
  // все клиенты не били в API синхронно.
  return attempt === 0 ? base : Math.round(base * (0.8 + Math.random() * 0.4))
}

function useTarnMediaVoice(
  voiceChannelId: string | null,
  authToken: string,
  mediaSession: TarnMediaSession | null,
  micId?: string,
  spkId?: string,
  audioProcessing?: AudioProcessing,
  camId?: string,
  onConnectSuccess?: () => void,
  onConnectError?: (err: Error) => void,
  voiceTuning?: VoiceTuning,
  onSessionForbidden?: (room: string) => Promise<boolean>
) {
  const ec = audioProcessing?.echoCancellation ?? true
  const ns = audioProcessing?.noiseSuppression ?? 'browser'
  const agc = audioProcessing?.autoGainControl ?? true
  const ovo = audioProcessing?.ownVoiceOnly ?? false
  const clicks = audioProcessing?.clickSuppression ?? false
  const inputMode = voiceTuning?.inputMode ?? 'voice'
  const vadThreshold = voiceTuning?.vadThreshold ?? 0
  const micGain = voiceTuning?.micGain ?? 100
  const pttKey = voiceTuning?.pttKey ?? 'Space'
  // Итоговый режим гейта транспорта: рация / активация голосом / открытый микрофон.
  const transmitMode: TarnMediaTransmitMode = inputMode === 'ptt' ? 'ptt' : vadThreshold > 0 ? 'vad' : 'open'
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  const [micIssue, setMicIssue] = useState<MicrophoneIssue>(null)
  // Ошибки устройств, которые раньше проглатывались: камера, экран, переключение.
  const [deviceError, setDeviceError] = useState<string | null>(null)
  // Сторож заводки приглушил входящий звук — показываем это пользователю.
  const [feedbackGuard, setFeedbackGuard] = useState(false)
  // Состояние своего шумодава: null — выключен, true — работает, false — включён,
  // но среда не потянула (нет AudioWorklet, не та частота, wasm не поднялся).
  const [noiseSuppressor, setNoiseSuppressor] = useState<boolean | null>(null)
  // То же для отдельного transient-фильтра. Раньше UI показывал только сохранённый
  // тумблер, даже если AudioWorklet тихо не загрузился.
  const [clickSuppressor, setClickSuppressor] = useState<boolean | null>(null)
  const [isConnected, setIsConnected] = useState(false)
  const [speaking, setSpeaking] = useState<Set<string>>(new Set())
  const [cameraOn, setCameraOn] = useState(false)
  const [screenOn, setScreenOn] = useState(false)
  const [deafened, setDeafened] = useState(false)
  const [videos, setVideos] = useState<CallVideo[]>([])
  const [participants, setParticipants] = useState<CallParticipant[]>([])
  const [ping, setPing] = useState<number | null>(null)
  const [quality, setQuality] = useState<VoiceConnectionQuality | null>(null)
  const [volumes, setVolumes] = useState<Record<string, number>>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('userVolumes') || '{}') as Record<string, unknown>
      return Object.fromEntries(
        Object.entries(stored).map(([username, volume]) => [
          username,
          clampUserVolume(typeof volume === 'number' ? volume : 1),
        ]),
      )
    } catch {
      return {}
    }
  })
  const [mutedUsers, setMutedUsers] = useState<Set<string>>(() => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem('mutedUsers') || '[]'))
    } catch {
      return new Set<string>()
    }
  })

  const transportRef = useRef<TarnMediaTransport | null>(null)
  // Контейнер для <audio> держим в ref, а не в state. Иначе его появление на
  // холодном старте меняло зависимость эффекта транспорта, и эффект пересоздавал
  // уже подключённый WebRTC-транспорт: лишний offer, пауза звука и повторный вход.
  const audioContainerRef = useRef<HTMLDivElement | null>(null)
  const setAudioContainer = useCallback((node: HTMLDivElement | null) => {
    audioContainerRef.current = node
  }, [])
  const participantsRef = useRef<Map<string, TarnMediaParticipant>>(new Map())
  const volumesRef = useRef(volumes)
  const mutedUsersRef = useRef(mutedUsers)
  const spatialRef = useRef<Record<string, number>>({})
  const mutedRef = useRef(false)
  const deafenedRef = useRef(false)
  const cameraOnRef = useRef(false)
  const screenOnRef = useRef(false)
  const micIdRef = useRef(micId)
  const spkIdRef = useRef(spkId)
  const camIdRef = useRef(camId)
  const audioProcRef = useRef<AudioProcessing>({
    echoCancellation: ec,
    noiseSuppression: ns,
    autoGainControl: agc,
    ownVoiceOnly: ovo,
    clickSuppression: clicks,
  })
  // Настройки микрофона держим в рефах: нужны при создании транспорта (в эффекте, не
  // зависящем от них) и для клавиши рации, не пересоздавая при этом коннект.
  const micGainRef = useRef(micGain)
  const transmitModeRef = useRef<TarnMediaTransmitMode>(transmitMode)
  const vadRmsRef = useRef(vadThresholdToRms(vadThreshold))
  const pttKeyRef = useRef(pttKey)
  const onConnectSuccessRef = useRef(onConnectSuccess)
  const onConnectErrorRef = useRef(onConnectError)
  const onSessionForbiddenRef = useRef(onSessionForbidden)

  useEffect(() => {
    onConnectSuccessRef.current = onConnectSuccess
    onConnectErrorRef.current = onConnectError
    onSessionForbiddenRef.current = onSessionForbidden
  }, [onConnectSuccess, onConnectError, onSessionForbidden])
  useEffect(() => { mutedRef.current = muted }, [muted])
  useEffect(() => { deafenedRef.current = deafened }, [deafened])
  useEffect(() => { cameraOnRef.current = cameraOn }, [cameraOn])
  useEffect(() => { screenOnRef.current = screenOn }, [screenOn])

  function effectiveVolume(username: string): number {
    if (mutedUsersRef.current.has(username)) return 0
    return (volumesRef.current[username] ?? 1) * (spatialRef.current[username] ?? 1)
  }

  function setSpatialGains(gains: Record<string, number>) {
    spatialRef.current = gains
    for (const participant of participantsRef.current.values()) {
      transportRef.current?.setParticipantVolume(participant.username)
    }
  }

  function setUserVolume(username: string, volume: number) {
    const normalized = clampUserVolume(volume)
    setVolumes((previous) => {
      const next = { ...previous, [username]: normalized }
      volumesRef.current = next
      try {
        localStorage.setItem('userVolumes', JSON.stringify(next))
      } catch {
        // Private browsing can reject storage writes.
      }
      return next
    })
    transportRef.current?.setParticipantVolume(username)
  }

  function setUserMuted(username: string, userMuted: boolean) {
    const next = new Set(mutedUsersRef.current)
    if (userMuted) next.add(username)
    else next.delete(username)
    mutedUsersRef.current = next
    setMutedUsers(next)
    try {
      localStorage.setItem('mutedUsers', JSON.stringify([...next]))
    } catch {
      // Private browsing can reject storage writes.
    }
    transportRef.current?.setParticipantVolume(username)
  }

  useEffect(() => {
    const previousMic = micIdRef.current
    const previousSpeaker = spkIdRef.current
    const previousCamera = camIdRef.current
    micIdRef.current = micId
    spkIdRef.current = spkId
    camIdRef.current = camId
    const transport = transportRef.current
    if (!transport || (previousMic === micId && previousSpeaker === spkId && previousCamera === camId)) return
    transport.switchDevices(micId, spkId, camId).catch((error) => {
      console.warn('Не удалось переключить устройство TarnMedia:', error)
      setDeviceError('Не удалось переключить устройство. Проверьте, что оно подключено и не занято другим приложением.')
    })
  }, [micId, spkId, camId])

  useEffect(() => {
    const next = {
      echoCancellation: ec,
      noiseSuppression: ns,
      autoGainControl: agc,
      ownVoiceOnly: ovo,
      clickSuppression: clicks,
    }
    const previous = audioProcRef.current
    audioProcRef.current = next
    const transport = transportRef.current
    if (!transport || (
      previous.echoCancellation === next.echoCancellation
      && previous.noiseSuppression === next.noiseSuppression
      && previous.autoGainControl === next.autoGainControl
      && previous.ownVoiceOnly === next.ownVoiceOnly
      && previous.clickSuppression === next.clickSuppression
    )) return
    // Гейт живёт в графе микрофона, а сам граф собирается на захвате — включить его
    // на лету нечем, нужен перезапуск, как и для остальной обработки.
    transport.restartMicrophone(micIdRef.current, next).catch(() => {
      setDeviceError('Не удалось применить настройки микрофона')
    })
  }, [ec, ns, agc, ovo, clicks])

  // Усиление входа и режим передачи (VAD/PTT/открытый) применяем к живому транспорту
  // без пересоздания коннекта.
  useEffect(() => {
    micGainRef.current = micGain
    transmitModeRef.current = transmitMode
    vadRmsRef.current = vadThresholdToRms(vadThreshold)
    const transport = transportRef.current
    if (!transport) return
    transport.setMicGain(micGain)
    transport.setTransmitPolicy(transmitMode, vadRmsRef.current)
  }, [micGain, transmitMode, vadThreshold])

  // Рация: пока зажата клавиша — микрофон открыт, иначе молчит. Клавиша сохраняется
  // в ref, listener не пересоздаётся при её смене. Потеря фокуса окна = отпустить.
  useEffect(() => {
    pttKeyRef.current = pttKey
  }, [pttKey])
  useEffect(() => {
    if (transmitMode !== 'ptt') return
    const isPttKey = (e: KeyboardEvent) => e.code === pttKeyRef.current
    const down = (e: KeyboardEvent) => {
      if (e.repeat || !isPttKey(e)) return
      transportRef.current?.setPttHeld(true)
    }
    const up = (e: KeyboardEvent) => {
      if (!isPttKey(e)) return
      transportRef.current?.setPttHeld(false)
    }
    const release = () => transportRef.current?.setPttHeld(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', release)
      release()
    }
  }, [transmitMode])

  useEffect(() => {
    if (!voiceChannelId || !mediaSession) return
    const channelId = voiceChannelId
    let cancelled = false
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let reconnectAttempts = 0
    let everConnected = false
    let successNotified = false
    let earlyConnectFailures = 0
    // Что пользователь потерял из-за обрыва и хочет вернуть сам. Ставится до
    // transport.close(): он сбрасывает видеосостояние через onVideos([]).
    let reconnectIntent: { camera: boolean } | null = null
    let wakeLock: WakeLockSentinel | null = null

    setMuted(false)
    setMicError(false)
    setMicIssue(null)
    setDeviceError(null)
    setFeedbackGuard(false)
    setIsConnected(false)
    setSpeaking(new Set())
    setCameraOn(false)
    setScreenOn(false)
    setDeafened(false)
    setVideos([])
    setParticipants([])
    setPing(null)
    setQuality(null)
    setNoiseSuppressor(null)
    setClickSuppressor(null)
    participantsRef.current = new Map()

    async function acquireWakeLock() {
      if (cancelled || !('wakeLock' in navigator)) return
      try {
        wakeLock = await navigator.wakeLock.request('screen')
        wakeLock.addEventListener('release', () => { wakeLock = null })
      } catch {
        // Wake lock is optional.
      }
    }

    function releaseWakeLock() {
      wakeLock?.release().catch(() => {})
      wakeLock = null
    }

    const resumeAudio = () => { void transportRef.current?.resumeAudio() }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      void acquireWakeLock()
      void transportRef.current?.resumeAudio()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    document.addEventListener('pointerdown', resumeAudio)
    document.addEventListener('touchstart', resumeAudio)

    // Вернуть участие в звонке: сервер снимает его, когда окно восстановления
    // истекло, а сам звонок при этом остаётся жить. Без этого клиент списал бы
    // разговор после десяти попыток, каждая из которых получала бы один и тот же
    // отказ. Не чаще раза в восемь секунд — иначе попытки шли бы одна за другой.
    let lastMembershipRestore = 0
    async function restoreCallMembership(room: string): Promise<boolean> {
      const restore = onSessionForbiddenRef.current
      if (!restore) return false
      const now = Date.now()
      if (now - lastMembershipRestore < 8_000) return false
      lastMembershipRestore = now
      try {
        return await restore(room)
      } catch {
        return false
      }
    }

    async function fetchMediaSession(): Promise<TarnMediaSession> {
      const fresh = await api.mediaSession(channelId, authToken) as TarnMediaSession
      if (fresh.backend !== 'tarnmedia') throw new Error('Медиа-сервер сменился во время звонка')
      return fresh
    }

    function scheduleReconnect(lastError: Error) {
      if (cancelled || reconnectTimer) return
      if (reconnectAttempts >= RECONNECT_DELAYS_MS.length) {
        onConnectErrorRef.current?.(new Error(`Не удалось восстановить звонок TarnMedia: ${lastError.message}`))
        return
      }
      const delay = reconnectDelay(reconnectAttempts)
      reconnectAttempts += 1
      reconnectTimer = setTimeout(() => {
        void (async () => {
          reconnectTimer = null
          if (cancelled) return
          try {
            await startTransport(await fetchMediaSession())
          } catch (error) {
            const normalized = error instanceof Error ? error : new Error('Не удалось обновить медиа-сессию')
            // Отказ по медиа-сессии означает, что участие в звонке сняли, а не то,
            // что сервер недоступен. Звонок на сервере при этом может быть жив —
            // вернёмся в него и попробуем ещё раз, прежде чем считать разговор
            // потерянным.
            if (isForbidden(normalized) && await restoreCallMembership(channelId)) {
              try {
                await startTransport(await fetchMediaSession())
                return
              } catch (retryError) {
                scheduleReconnect(retryError instanceof Error ? retryError : new Error('Не удалось обновить медиа-сессию'))
                return
              }
            }
            scheduleReconnect(normalized)
          }
        })()
      }, delay)
    }

    async function startTransport(session: TarnMediaSession) {
      if (cancelled) return
      const previous = transportRef.current
      previous?.close()
      setNoiseSuppressor(null)
      setClickSuppressor(null)

      const transport: TarnMediaTransport = new TarnMediaTransport(session, {
        micId: micIdRef.current,
        speakerId: spkIdRef.current,
        cameraId: camIdRef.current,
        audioProcessing: audioProcRef.current,
        micGain: micGainRef.current,
        // Apply the gate before the very first capture, rather than waiting
        // for RTCPeerConnection to reach "connected". This keeps PTT/VAD
        // closed from the first RTP packet.
        transmitMode: transmitModeRef.current,
        vadThreshold: vadRmsRef.current,
        // Android WebView does not reliably render a remote TarnMedia track
        // connected only to an AudioContext destination. Keep its native
        // HTMLAudioElement playback path; it is also resumed on each tap.
        webAudioMix: false,
        androidAudioPath: MOBILE_AUDIO_PATH,
        awaitCallAudioRoute: whenNativeCallAudioReady,
        onNoiseSuppressor: (active) => {
          if (!cancelled && transportRef.current === transport) setNoiseSuppressor(active)
        },
        onClickSuppressor: (active) => {
          if (!cancelled && transportRef.current === transport) setClickSuppressor(active)
        },
        onFeedbackGuard: (active) => {
          if (cancelled || transportRef.current !== transport) return
          setFeedbackGuard(active)
        },
        audioContainer: audioContainerRef.current,
        getParticipantVolume: effectiveVolume,
        onConnected: () => {
          if (cancelled || transportRef.current !== transport) return
          everConnected = true
          reconnectAttempts = 0
          earlyConnectFailures = 0
          setIsConnected(true)
          setQuality('excellent')
          if (!successNotified) {
            successNotified = true
            onConnectSuccessRef.current?.()
          }
          void acquireWakeLock()
          void transport.resumeAudio()
          // Применяем режим передачи после старта (важно для VAD — поднимет граф с анализатором).
          transport.setTransmitPolicy(transmitModeRef.current, vadRmsRef.current)
        },
        onDisconnected: (error) => {
          if (cancelled || transportRef.current !== transport) return
          // Намерение вернуть камеру запоминаем до close(): он сбрасывает
          // видеосостояние через onVideos([]), и после этого уже не отличить
          // «была включена» от «пользователь её сам выключил».
          reconnectIntent = { camera: cameraOnRef.current }
          setIsConnected(false)
          setPing(null)
          setQuality('lost')
          setNoiseSuppressor(null)
          transport.close()
          transportRef.current = null
          scheduleReconnect(error)
        },
        onParticipants: (snapshot) => {
          if (cancelled || transportRef.current !== transport) return
          participantsRef.current = new Map(snapshot.map((participant) => [participant.participantId, participant]))
          setParticipants(snapshot.map((participant) => ({
            identity: participant.participantId,
            username: participant.username,
            name: participant.displayName || participant.username,
            avatarUrl: participant.avatarUrl ?? null,
            isLocal: participant.participantId === transport.participantId,
            micMuted: participant.micMuted,
          })))
        },
        onVideos: (snapshot: TarnMediaVideo[]) => {
          if (cancelled || transportRef.current !== transport) return
          setCameraOn(snapshot.some((video) => video.isLocal && video.source === 'camera'))
          setScreenOn(snapshot.some((video) => video.isLocal && video.source === 'screen'))
          setVideos(snapshot.map((video) => ({
            id: video.id,
            identity: participantsRef.current.get(video.participantId)?.username ?? video.participantId,
            source: video.source,
            isLocal: video.isLocal,
            track: video.track,
          })))
        },
        onSpeaking: (active) => { if (!cancelled) setSpeaking(active) },
        onStats: (stats) => {
          if (cancelled || transportRef.current !== transport) return
          setPing(stats.ping)
          setQuality(stats.quality)
        },
        onMicError: (error) => {
          if (cancelled) return
          setMicError(Boolean(error))
          setMicIssue(microphoneIssueFromError(error))
        },
        onError: (error) => console.warn('Ошибка сигналинга TarnMedia:', error),
      })
      transportRef.current = transport
      try {
        // Restore call controls before connect() starts capture or publishes local state.
        if (everConnected) {
          transport.setDeafened(deafenedRef.current)
          await transport.setMuted(mutedRef.current)
        }
        await transport.connect()
        // Камеру после реконнекта возвращаем сами: getUserMedia не требует жеста.
        // Демонстрацию экрана — нельзя, getDisplayMedia без свежего действия
        // пользователя браузер отклонит, её человек включает заново сам.
        if (reconnectIntent?.camera) {
          reconnectIntent = null
          await transport.setCameraEnabled(true, camIdRef.current).catch(() => {})
        }
      } catch (error) {
        if (cancelled || transportRef.current !== transport) return
        transport.close()
        transportRef.current = null
        const normalized = error instanceof Error ? error : new Error('Неизвестная ошибка TarnMedia')
        // Один ранний сбой пути больше не завершает звонок. Повторяем через
        // общий scheduleReconnect (свежий mediaSession = новые credentials и
        // новая TURN-аллокация), но с ограниченным бюджетом до первого успеха.
        if (!everConnected) {
          if (earlyConnectFailures >= MAX_EARLY_CONNECT_RETRIES) {
            onConnectErrorRef.current?.(normalized)
            return
          }
          earlyConnectFailures += 1
        }
        scheduleReconnect(normalized)
      }
    }

    void startTransport(mediaSession)

    return () => {
      cancelled = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      document.removeEventListener('pointerdown', resumeAudio)
      document.removeEventListener('touchstart', resumeAudio)
      releaseWakeLock()
      transportRef.current?.close()
      transportRef.current = null
      participantsRef.current = new Map()
      setSpeaking(new Set())
      setVideos([])
      setParticipants([])
      setPing(null)
      setQuality(null)
      setCameraOn(false)
      setScreenOn(false)
      setDeafened(false)
      setIsConnected(false)
      setFeedbackGuard(false)
      setNoiseSuppressor(null)
      setClickSuppressor(null)
      if (audioContainerRef.current) audioContainerRef.current.innerHTML = ''
    }
  }, [voiceChannelId, authToken, mediaSession])

  async function toggleMute() {
    const transport = transportRef.current
    if (!transport) return
    const next = !mutedRef.current
    try {
      await transport.setMuted(next)
      setMuted(next)
      if (!next && deafenedRef.current) {
        transport.setDeafened(false)
        setDeafened(false)
      }
    } catch {
      // Keep the previous UI state when the sender cannot be updated.
      setDeviceError('Не удалось переключить микрофон')
    }
  }

  async function retryMicrophone(): Promise<boolean> {
    const transport = transportRef.current
    if (!transport) return false
    try {
      await transport.restartMicrophone(micIdRef.current, audioProcRef.current)
      setDeviceError(null)
      return true
    } catch {
      // onMicError keeps the exact failure category in sync with the UI.
      return false
    }
  }

  function clearDeviceError() {
    setDeviceError(null)
  }

  async function toggleDeafen() {
    const transport = transportRef.current
    if (!transport) return
    const next = !deafenedRef.current
    transport.setDeafened(next)
    setDeafened(next)
    try {
      await transport.setMuted(next)
      setMuted(next)
    } catch {
      setDeviceError('Не удалось переключить микрофон')
    }
  }

  async function toggleCamera() {
    const transport = transportRef.current
    if (!transport) return
    try {
      await transport.setCameraEnabled(!cameraOnRef.current, camIdRef.current)
    } catch {
      // cameraOn остаётся false, но причину больше не скрываем.
      setDeviceError('Не удалось включить камеру. Проверьте разрешение и устройство.')
    }
  }

  async function setScreenEnabled(enabled: boolean, settings?: ScreenShareSettings) {
    const transport = transportRef.current
    if (!transport) {
      if (!enabled) return
      throw new Error('Сначала подключитесь к голосовой комнате')
    }
    await transport.setScreenEnabled(enabled, settings)
  }

  async function toggleScreen() {
    const transport = transportRef.current
    if (!transport) return
    try {
      await transport.setScreenEnabled(!screenOnRef.current)
    } catch {
      // Пользователь мог отменить выбор экрана, но причина всё равно должна быть видна.
      setDeviceError('Демонстрация экрана не включилась')
    }
  }

  return {
    muted,
    toggleMute,
    micError,
    micIssue,
    retryMicrophone,
    deviceError,
    clearDeviceError,
    setAudioContainer,
    speaking,
    cameraOn,
    toggleCamera,
    screenOn,
    toggleScreen,
    setScreenEnabled,
    deafened,
    toggleDeafen,
    videos,
    participants,
    ping,
    quality,
    volumes,
    setUserVolume,
    mutedUsers,
    setUserMuted,
    setSpatialGains,
    isConnected,
    feedbackGuard,
    noiseSuppressor,
    clickSuppressor,
  }
}

export function useVoice(
  voiceChannelId: string | null,
  authToken: string,
  micId?: string,
  spkId?: string,
  audioProcessing?: AudioProcessing,
  camId?: string,
  onConnectSuccess?: () => void,
  onConnectError?: (err: Error) => void,
  voiceTuning?: VoiceTuning,
  onSessionForbidden?: (room: string) => Promise<boolean>
) {
  const sessionKey = voiceChannelId ? `${voiceChannelId}\u0000${authToken}` : ''
  const [sessionState, setSessionState] = useState<{ key: string; session: TarnMediaSession } | null>(null)
  const onConnectErrorRef = useRef(onConnectError)
  useEffect(() => { onConnectErrorRef.current = onConnectError }, [onConnectError])

  useEffect(() => {
    if (!voiceChannelId) return
    let cancelled = false
    api.mediaSession(voiceChannelId, authToken)
      .then((session: TarnMediaSession) => {
        if (session.backend !== 'tarnmedia') {
          throw new Error('Сервер вернул неподдерживаемый медиабэкенд')
        }
        if (!cancelled) setSessionState({ key: sessionKey, session })
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          onConnectErrorRef.current?.(error instanceof Error ? error : new Error('Не удалось получить медиа-сессию'))
        }
      })
    return () => { cancelled = true }
  }, [voiceChannelId, authToken, sessionKey])

  const session = sessionState?.key === sessionKey ? sessionState.session : null
  return useTarnMediaVoice(
    session ? voiceChannelId : null,
    authToken,
    session,
    micId,
    spkId,
    audioProcessing,
    camId,
    onConnectSuccess,
    onConnectError,
    voiceTuning,
    onSessionForbidden
  )
}

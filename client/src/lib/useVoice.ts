import { useEffect, useRef, useState } from 'react'
import type {
  Room,
  Track,
  ConnectionQuality,
  RemoteTrack,
  RemoteParticipant,
  Participant,
  LocalTrackPublication
} from 'livekit-client'
import { api } from './api'
import { Capacitor } from '@capacitor/core'
import { whenNativeCallAudioReady } from './nativeCallAudio'
import {
  TarnMediaTransport,
  type AttachableMediaTrack,
  type TarnMediaParticipant,
  type TarnMediaSession,
  type TarnMediaTransmitMode,
  type TarnMediaVideo,
} from './tarnMediaTransport'

// livekit-client — самая тяжёлая зависимость клиента (медиа/WebRTC-движок), а нужна только
// тем, кто реально заходит в голос. Грузим её динамически при первом подключении, а не
// вместе со стартовым бандлом — см. память по оптимизации бандла.
let livekitModulePromise: Promise<typeof import('livekit-client')> | null = null
function loadLivekit() {
  if (!livekitModulePromise) livekitModulePromise = import('livekit-client')
  return livekitModulePromise
}

// На нативе (Android WebView) HTMLMediaElement.volume для WebRTC-звука игнорируется —
// громкость уходит в системный поток «звонка». Поэтому на нативе включаем webAudioMix:
// LiveKit проигрывает звук через Web Audio (AudioContext), а громкость регулируется
// gain-узлом per-user. На десктопе/вебе оставляем как было (там работают el.volume и
// выбор устройства вывода через setSinkId, который Web Audio ломает).
const WEB_AUDIO_MIX = Capacitor.isNativePlatform()
// Вторую копию удалённого трека Android даёт одинаково и в WebView, и в мобильном
// Chrome: приглушённая ветка Web Audio всё равно рендерится и звучит задержанным
// дублем поверх <audio>. Дефект платформенный, а не оболочки, поэтому проверяем
// Android вообще — Capacitor.getPlatform() в браузере телефона вернёт 'web'.
const ANDROID_AUDIO_PATH = Capacitor.getPlatform() === 'android'
  || (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent))

// Видео-дорожка участника (камера или демонстрация экрана) для отрисовки в окне звонка
export interface CallVideo {
  id: string
  identity: string // username из metadata LiveKit
  source: 'camera' | 'screen'
  isLocal: boolean
  track: AttachableMediaTrack
}

export type VoiceConnectionQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'

// Участник звонка/комнаты — для списка в окне звонка. Имя/аватар берём из metadata токена
// (см. /livekit/token), чтобы показать даже не-друзей в групповом звонке.
export interface CallParticipant {
  identity: string // полный identity LiveKit ("userId__rand") — уникальный ключ строки
  username: string // username из metadata — ключ для громкости/мьюта
  name: string // displayName из metadata или username
  avatarUrl: string | null
  isLocal: boolean
  micMuted: boolean
}

// Голос на LiveKit: подключаемся к «комнате» (= голосовому каналу), публикуем
// микрофон, слушаем чужие аудио-дорожки. Всю WebRTC-работу берёт на себя
// LiveKit-сервер (SFU) — клиент общается только с ним, без P2P между участниками.
// Дополнительно: камера, демонстрация экрана, «оглушение», пинг (RTT) и качество связи.
export interface AudioProcessing {
  echoCancellation: boolean // эходав: подавление эха собственного динамика
  noiseSuppression: boolean // шумодав: подавление фонового шума
  autoGainControl: boolean // автоусиление громкости микрофона
}

// Режим передачи микрофона: активация голосом или рация (push-to-talk).
export type VoiceInputMode = 'voice' | 'ptt'

// Тонкая настройка микрофона (сверх эхо-/шумоподавления). Применяется на TarnMedia.
export interface VoiceTuning {
  inputMode: VoiceInputMode // 'voice' — активация голосом; 'ptt' — рация
  vadThreshold: number // 0..100 (%), 0 = открытый микрофон (без порога)
  micGain: number // 0..200 (%), 100 = без изменений
  pttKey: string // KeyboardEvent.code клавиши рации, напр. 'Space'
}

export const DEFAULT_VOICE_TUNING: VoiceTuning = {
  inputMode: 'voice',
  vadThreshold: 0,
  micGain: 100,
  pttKey: 'Space',
}

interface VoiceParticipantMetadata {
  userId?: string
  username?: string
  displayName?: string
  avatarUrl?: string | null
}

function participantMetadata(participant: Participant): VoiceParticipantMetadata {
  try {
    return participant.metadata ? JSON.parse(participant.metadata) as VoiceParticipantMetadata : {}
  } catch {
    return {}
  }
}

function legacyIdentityName(identity: string): string {
  const separator = identity.lastIndexOf('__')
  return separator > 0 ? identity.slice(0, separator) : identity
}

function participantUsername(participant: Participant): string {
  const metadata = participantMetadata(participant)
  return metadata.username || participant.name || legacyIdentityName(participant.identity)
}

interface LiveKitMediaSession {
  backend: 'livekit'
  token: string
  url: string
}

type MediaSession = LiveKitMediaSession | TarnMediaSession

function useLiveKitVoice(
  voiceChannelId: string | null,
  authToken: string,
  mediaSession: LiveKitMediaSession | null,
  micId?: string,
  spkId?: string,
  audioProcessing?: AudioProcessing,
  camId?: string,
  onConnectSuccess?: () => void,
  onConnectError?: (err: Error) => void
) {
  // Флаги обработки микрофона (по умолчанию всё включено — как в браузере по дефолту)
  const ec = audioProcessing?.echoCancellation ?? true
  const ns = audioProcessing?.noiseSuppression ?? true
  const agc = audioProcessing?.autoGainControl ?? true
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  const [isConnected, setIsConnected] = useState(false)
  const [speaking, setSpeaking] = useState<Set<string>>(new Set()) // username'ы тех, кто сейчас говорит
  const [cameraOn, setCameraOn] = useState(false)
  const [screenOn, setScreenOn] = useState(false)
  const [deafened, setDeafened] = useState(false) // «оглушить»: глушим и входящий звук, и микрофон
  const [videos, setVideos] = useState<CallVideo[]>([]) // активные видео-дорожки (камера/экран)
  const [participants, setParticipants] = useState<CallParticipant[]>([]) // все в комнате (для списка звонка)
  const [ping, setPing] = useState<number | null>(null) // RTT в мс (сглаженный)
  const [quality, setQuality] = useState<VoiceConnectionQuality | null>(null) // качество связи (наш участник)
  // Индивидуальная громкость на каждого собеседника (1 = 100%). Ключ — username.
  const [volumes, setVolumes] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('userVolumes') || '{}')
    } catch {
      return {}
    }
  })
  const volumesRef = useRef<Record<string, number>>(volumes)
  // Локальный мьют по собеседнику («заглушить для меня»): слышим всех, кроме этих username'ов.
  // Только у нас — другим участникам его по-прежнему слышно. Ползунок при этом не трогаем,
  // чтобы при снятии мьюта вернулась прежняя громкость.
  const [mutedUsers, setMutedUsers] = useState<Set<string>>(() => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem('mutedUsers') || '[]'))
    } catch {
      return new Set<string>()
    }
  })
  const mutedUsersRef = useRef<Set<string>>(mutedUsers)
  // Множитель громкости по расстоянию (пространственная комната): username -> [0..1]. 1 = без изменений.
  const spatialRef = useRef<Record<string, number>>({})
  const roomRef = useRef<Room | null>(null)
  const audioContainerRef = useRef<HTMLDivElement>(null)
  const mutedRef = useRef(false)
  const cameraOnRef = useRef(false)
  const screenOnRef = useRef(false)
  const deafenedRef = useRef(false)
  const micIdRef = useRef<string | undefined>(micId)
  const spkIdRef = useRef<string | undefined>(spkId)
  const camIdRef = useRef<string | undefined>(camId)
  const audioProcRef = useRef<AudioProcessing>({ echoCancellation: ec, noiseSuppression: ns, autoGainControl: agc })
  // onConnectSuccess/onConnectError идут из VoiceProvider как useCallback, завязанные на callStatus/hangUp —
  // их identity меняется посреди звонка (например, в момент accept, когда статус 'outgoing'→'active'),
  // хотя сама голосовая комната менять не нужно. Держим их в рефах и НЕ включаем в deps эффекта ниже —
  // иначе смена identity рвёт и пересоздаёт живой LiveKit-коннект (лишний реконнект, скачок пинга).
  const onConnectSuccessRef = useRef(onConnectSuccess)
  const onConnectErrorRef = useRef(onConnectError)
  useEffect(() => {
    onConnectSuccessRef.current = onConnectSuccess
    onConnectErrorRef.current = onConnectError
  }, [onConnectSuccess, onConnectError])

  useEffect(() => {
    audioProcRef.current = { echoCancellation: ec, noiseSuppression: ns, autoGainControl: agc }
  }, [ec, ns, agc])
  useEffect(() => {
    mutedRef.current = muted
  }, [muted])
  useEffect(() => {
    cameraOnRef.current = cameraOn
  }, [cameraOn])
  useEffect(() => {
    screenOnRef.current = screenOn
  }, [screenOn])
  useEffect(() => {
    deafenedRef.current = deafened
  }, [deafened])

  // Заглушить/включить весь входящий звук.
  // desktop/web — мьютим скрытые <audio>; native (webAudioMix) — звук идёт через Web Audio,
  // сам <audio> уже заглушён LiveKit'ом, поэтому глушим громкостью (gain → 0 и обратно).
  // Итоговая громкость участника = ручная (ползунок) × пространственная (по расстоянию).
  // На нативе «оглушение» = 0 (там это единственный путь к тишине; на десктопе глушим сам <audio>).
  function effVol(name: string): number {
    if (WEB_AUDIO_MIX && deafenedRef.current) return 0
    if (mutedUsersRef.current.has(name)) return 0
    const manual = volumesRef.current[name] ?? 1
    const spatial = spatialRef.current[name] ?? 1
    return manual * spatial
  }

  function setOutputMuted(mute: boolean) {
    if (WEB_AUDIO_MIX) {
      roomRef.current?.remoteParticipants.forEach((p) => {
        p.setVolume(mute ? 0 : effVol(participantUsername(p)))
      })
      return
    }
    const c = audioContainerRef.current
    if (!c) return
    c.querySelectorAll('audio').forEach((el) => {
      ;(el as HTMLAudioElement).muted = mute
    })
  }

  // Вернуть участнику его громкость (при появлении дорожки и при смене настроек) — учитывает
  // и ручной ползунок, и пространственный множитель. Срабатывает на каждом TrackSubscribed.
  function applyVolume(p: RemoteParticipant) {
    p.setVolume(effVol(participantUsername(p)))
  }

  // Применить пространственные множители (громкость по расстоянию). Зовётся из spatial-слоя при
  // каждом движении: gains = username -> множитель [0..1]. Перемножается с ручной громкостью.
  function setSpatialGains(gains: Record<string, number>) {
    spatialRef.current = gains
    roomRef.current?.remoteParticipants.forEach((p) => {
      p.setVolume(effVol(participantUsername(p)))
    })
  }

  // Поставить громкость собеседнику (1 = 100%, до 2 = 200%). Сохраняем и применяем сразу.
  function setUserVolume(username: string, volume: number) {
    setVolumes((prev) => {
      const next = { ...prev, [username]: volume }
      volumesRef.current = next
      try {
        localStorage.setItem('userVolumes', JSON.stringify(next))
      } catch {
        /* приватный режим — игнорируем */
      }
      return next
    })
    roomRef.current?.remoteParticipants.forEach((p) => {
      if (participantUsername(p) === username) p.setVolume(effVol(username))
    })
  }

  // Заглушить/включить собеседника локально («заглушить для меня»). Реализовано громкостью 0
  // через тот же setVolume-путь, что и ползунок — работает и на десктопе, и на нативе (Web Audio),
  // и переживает переподключения (effVol пересчитывается на каждом TrackSubscribed).
  function setUserMuted(username: string, muted: boolean) {
    // next собираем синхронно (не в апдейтере setState): сразу после нужен свежий реф для effVol
    const next = new Set(mutedUsersRef.current)
    if (muted) next.add(username)
    else next.delete(username)
    mutedUsersRef.current = next
    setMutedUsers(next)
    try {
      localStorage.setItem('mutedUsers', JSON.stringify([...next]))
    } catch {
      /* приватный режим — игнорируем */
    }
    roomRef.current?.remoteParticipants.forEach((p) => {
      if (participantUsername(p) === username) p.setVolume(effVol(username))
    })
  }

  // Смена устройств звука: обновляем рефы и применяем к активной комнате на лету
  useEffect(() => {
    micIdRef.current = micId
    spkIdRef.current = spkId
    camIdRef.current = camId
    const room = roomRef.current
    if (!room) return
    if (micId) room.switchActiveDevice('audioinput', micId).catch(() => {})
    if (spkId) room.switchActiveDevice('audiooutput', spkId).catch(() => {})
    // Камеру переключаем на лету только если она сейчас включена (иначе дорожки нет)
    if (camId && cameraOnRef.current) room.switchActiveDevice('videoinput', camId).catch(() => {})
  }, [micId, spkId, camId])

  // Смена шумодава/эходава во время разговора: перезапускаем микрофонную дорожку
  // с новыми ограничениями (на первом рендере комнаты ещё нет — тихо выходим).
  useEffect(() => {
    const room = roomRef.current
    if (!room) return
    loadLivekit().then(({ Track }) => {
      const track = room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack
      track
        ?.restartTrack({
          echoCancellation: ec,
          noiseSuppression: ns,
          autoGainControl: agc,
          ...(micIdRef.current ? { deviceId: micIdRef.current } : {})
        })
        .catch(() => {})
    })
  }, [ec, ns, agc])

  useEffect(() => {
    if (!voiceChannelId || !mediaSession) return
    const channelId = voiceChannelId
    const initialSession = mediaSession
    let cancelled = false
    setMuted(false)
    setMicError(false)
    setCameraOn(false)
    setScreenOn(false)
    setDeafened(false)
    setVideos([])
    setParticipants([])
    setPing(null)
    setQuality(null)
    setIsConnected(false)

    // Тело настройки комнаты дожидается динамической подгрузки livekit-client (см. loadLivekit
    // выше) — поэтому teardown собираем в переменную и наполняем её ПОСЛЕ того, как комната
    // реально создана. Если эффект размонтируют до того, как модуль подгрузится, `cancelled`
    // не даст .then() ничего создать — teardown() останется пустышкой, чистить нечего.
    let teardown = () => {}

    loadLivekit().then(({ Room, RoomEvent, Track, ConnectionQuality, DisconnectReason, ScreenSharePresets }) => {
      if (cancelled) return

      const room = new Room({
        // adaptiveStream/dynacast выключены по дефолту в LiveKit SDK. adaptiveStream подстраивает
        // разрешение входящего видео под реальный размер плеера у зрителя, dynacast перестаёт
        // форвардить слои/треки, которые прямо сейчас никто не подписан/не смотрит — вместе это
        // и есть основной запас качества при росте числа участников в комнате.
        adaptiveStream: true,
        dynacast: true,
        // На нативе — проигрывание через Web Audio, чтобы работала per-user громкость (см. WEB_AUDIO_MIX)
        webAudioMix: WEB_AUDIO_MIX,
        // Начальные ограничения захвата микрофона (шумодав/эходав/автоусиление)
        audioCaptureDefaults: {
          echoCancellation: audioProcRef.current.echoCancellation,
          noiseSuppression: audioProcRef.current.noiseSuppression,
          autoGainControl: audioProcRef.current.autoGainControl,
          ...(micIdRef.current ? { deviceId: micIdRef.current } : {})
        },
        // Дефолт LiveKit для шаринга экрана — 1080p@15fps (рассчитан на статичный текст).
        // Поднимаем до 30fps, чтобы видео/анимация в шаринге не дёргались.
        publishDefaults: {
          screenShareEncoding: ScreenSharePresets.h1080fps30.encoding
        }
      })
      roomRef.current = room

      // Пересобрать список видео-дорожек (камеры/экраны) со всех участников
      function refreshVideos() {
        const list: CallVideo[] = []
        const collect = (p: Participant, isLocal: boolean) => {
          p.trackPublications.forEach((pub) => {
            const t = pub.track
            if (!t || t.kind !== Track.Kind.Video || pub.isMuted) return
            const source =
              pub.source === Track.Source.ScreenShare ? 'screen' : pub.source === Track.Source.Camera ? 'camera' : null
            if (!source) return
            list.push({ id: pub.trackSid, identity: participantUsername(p), source, isLocal, track: t })
          })
        }
        collect(room.localParticipant, true)
        room.remoteParticipants.forEach((p) => collect(p, false))
        setVideos(list)
      }

      // Пересобрать список участников комнаты (для панели/сетки в окне звонка)
      function refreshParticipants() {
        const build = (p: Participant, isLocal: boolean): CallParticipant => {
          const metadata = participantMetadata(p)
          const username = participantUsername(p)
          const name = metadata.displayName || username
          const avatarUrl = metadata.avatarUrl ?? null
          const micPub = p.getTrackPublication(Track.Source.Microphone)
          return {
            identity: p.identity,
            username,
            name,
            avatarUrl,
            isLocal,
            micMuted: isLocal ? mutedRef.current : micPub ? micPub.isMuted : true
          }
        }
        const list: CallParticipant[] = [build(room.localParticipant, true)]
        room.remoteParticipants.forEach((p) => list.push(build(p, false)))
        setParticipants(list)
      }

      // --- Wake Lock: не даём экрану гаснуть во время звонка ---
      // На телефоне при блокировке экрана ОС приостанавливает микрофон: собеседника
      // перестаёт быть слышно, хотя из голосового канала он не выходил. Пока мы в
      // канале — держим экран включённым (где API поддерживается).
      let wakeLock: WakeLockSentinel | null = null
      async function acquireWakeLock() {
        if (cancelled || !('wakeLock' in navigator)) return
        try {
          wakeLock = await navigator.wakeLock.request('screen')
          wakeLock.addEventListener('release', () => {
            wakeLock = null
          })
        } catch {
          /* нет поддержки/прав — не критично */
        }
      }
      function releaseWakeLock() {
        wakeLock?.release().catch(() => {})
        wakeLock = null
      }

      // Возврат вкладки на передний план: wake lock авто-снимается при уходе в фон,
      // поэтому берём заново. Заодно возобновляем воспроизведение звука и
      // переподтверждаем микрофон — мобильная ОС могла их приглушить за время в фоне.
      async function onVisibilityChange() {
        if (cancelled || document.visibilityState !== 'visible') return
        await acquireWakeLock()
        try {
          await room.startAudio()
          await room.localParticipant.setMicrophoneEnabled(!mutedRef.current)
        } catch {
          /* игнорируем */
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)

      // Мобильный WebView блокирует автоплей входящего звука до жеста пользователя.
      // startAudio() требует пользовательского жеста — добиваем по первому касанию.
      const resumeAudioOnGesture = () => {
        roomRef.current?.startAudio().catch(() => {})
      }
      document.addEventListener('pointerdown', resumeAudioOnGesture)
      document.addEventListener('touchstart', resumeAudioOnGesture)

      // Появилась чужая аудио-дорожка — подключаем её к скрытому <audio>; видео — в список.
      // ВАЖНО: тут же возвращаем участнику его сохранённую громкость. Это событие
      // срабатывает при каждом появлении аудио — переподключился участник, мы перезашли
      // в комнату, LiveKit пересоздал элемент, обновили страницу, участник сменил дорожку —
      // поэтому громкость не «слетает» к 100%, а каждый раз восстанавливается.
      room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach()
          el.autoplay = true
          // на нативе сам элемент глушит LiveKit (звук идёт через Web Audio), оглушение — через gain (applyVolume ниже);
          // на десктопе/вебе глушим элемент напрямую
          if (!WEB_AUDIO_MIX) el.muted = deafenedRef.current
          // Вывод в выбранный динамик (где поддерживается setSinkId — Chromium/Electron)
          if (spkIdRef.current) {
            const audioEl = el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }
            audioEl.setSinkId?.(spkIdRef.current)?.catch(() => {})
          }
          audioContainerRef.current?.appendChild(el)
          applyVolume(participant)
          refreshParticipants()
        } else {
          refreshVideos()
        }
      })
      room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove())
        else refreshVideos()
      })
      room.on(RoomEvent.TrackMuted, () => {
        refreshVideos()
        refreshParticipants()
      })
      room.on(RoomEvent.TrackUnmuted, () => {
        refreshVideos()
        refreshParticipants()
      })
      room.on(RoomEvent.ParticipantConnected, () => refreshParticipants())
      room.on(RoomEvent.ParticipantDisconnected, () => refreshParticipants())
      room.on(RoomEvent.LocalTrackPublished, (pub: LocalTrackPublication) => {
        if (pub.source === Track.Source.Camera) setCameraOn(true)
        if (pub.source === Track.Source.ScreenShare) setScreenOn(true)
        refreshVideos()
      })
      room.on(RoomEvent.LocalTrackUnpublished, (pub: LocalTrackPublication) => {
        // экран можно остановить через системную плашку браузера — синхронизируем состояние
        if (pub.source === Track.Source.Camera) setCameraOn(false)
        if (pub.source === Track.Source.ScreenShare) setScreenOn(false)
        refreshVideos()
      })
      // Кто сейчас говорит — для индикации (username берём из metadata токена).
      room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        setSpeaking(new Set(speakers.map(participantUsername)))
      })
      // Качество связи нашего участника. Троттлим (не чаще раза в ~5с), чтобы подпись
      // не «скакала» при пограничном качестве — показываем последнее значение на границе окна.
      let lastQualityAt = 0
      let qualityTimer: ReturnType<typeof setTimeout> | undefined
      room.on(RoomEvent.ConnectionQualityChanged, (q: ConnectionQuality, participant: Participant) => {
        if (participant.identity !== room.localParticipant.identity) return
        const apply = () => {
          lastQualityAt = Date.now()
          if (!cancelled) setQuality(q)
        }
        const since = Date.now() - lastQualityAt
        clearTimeout(qualityTimer)
        if (since >= 5000) apply()
        else qualityTimer = setTimeout(apply, 5000 - since)
      })
      room.on(RoomEvent.Reconnecting, () => {
        if (!cancelled) {
          setQuality(ConnectionQuality.Lost)
          setPing(null)
        }
      })
      room.on(RoomEvent.Reconnected, () => {
        if (!cancelled) {
          setQuality(ConnectionQuality.Excellent)
        }
      })

      // Пинг (RTT) — раз в 2с из статистики WebRTC исходящего аудио, сглаживаем средним
      // по последним замерам, чтобы число не дёргалось.
      const pingSamples: number[] = []
      const statsTimer = setInterval(async () => {
        const r = roomRef.current
        if (!r) return
        try {
          const pub = r.localParticipant.getTrackPublication(Track.Source.Microphone)
          const report = await pub?.track?.getRTCStatsReport()
          if (!report) return
          let rtt: number | undefined
          report.forEach((s: { type?: string; roundTripTime?: number }) => {
            if (s.type === 'remote-inbound-rtp' && typeof s.roundTripTime === 'number') rtt = s.roundTripTime
          })
          if (rtt === undefined) {
            report.forEach((s: { type?: string; nominated?: boolean; currentRoundTripTime?: number }) => {
              if (s.type === 'candidate-pair' && s.nominated && typeof s.currentRoundTripTime === 'number')
                rtt = s.currentRoundTripTime
            })
          }
          if (rtt !== undefined && !cancelled) {
            pingSamples.push(rtt * 1000)
            if (pingSamples.length > 4) pingSamples.shift()
            // Первый замер сразу после коннекта часто завышен (разгон congestion control ещё
            // не закончился) — ждём хотя бы 2 замера, чтобы не показывать разовый скачок как факт.
            if (pingSamples.length >= 2) {
              const avg = pingSamples.reduce((a, b) => a + b, 0) / pingSamples.length
              setPing(Math.round(avg))
            }
          }
        } catch {
          /* статистика недоступна — пропускаем тик */
        }
      }, 2000)

      async function connectRoom(refreshSession = false) {
        try {
          const tokenData = refreshSession
            ? await api.mediaSession(channelId, authToken) as MediaSession
            : initialSession
          if (tokenData.backend !== 'livekit') {
            throw new Error('Медиа-сервер сменился во время переподключения')
          }
          const { token, url } = tokenData
          if (cancelled) return
          if (!token || !url) throw new Error('Сервер не выдал параметры подключения LiveKit')

          await room.connect(url, token)

          if (!cancelled) {
            setIsConnected(true)
            onConnectSuccessRef.current?.()
          }

          try {
            if (micIdRef.current) await room.switchActiveDevice('audioinput', micIdRef.current)
          } catch (e) {
            console.warn('Не удалось выбрать микрофон:', e)
          }

          try {
            if (spkIdRef.current) await room.switchActiveDevice('audiooutput', spkIdRef.current)
          } catch (e) {
            console.warn('Не удалось выбрать динамики:', e)
          }

          try {
            await room.localParticipant.setMicrophoneEnabled(!mutedRef.current)
          } catch (err) {
            console.error('Не удалось включить микрофон:', err)
            if (!cancelled) setMicError(true)
          }

          refreshParticipants()
          await acquireWakeLock()
          room.startAudio().catch(() => {})
        } catch (err) {
          console.error('Ошибка подключения голоса (LiveKit):', err)
          if (!cancelled) {
            setIsConnected(false)
            onConnectErrorRef.current?.(err instanceof Error ? err : new Error('Неизвестная ошибка LiveKit'))
          }
        }
      }

      room.on(RoomEvent.Disconnected, (reason) => {
        console.warn('LiveKit room disconnected. Reason:', reason)
        // Если отключились не по своей инициативе и не из-за дублирующего подключения (вытеснения):
        if (!cancelled && reason !== DisconnectReason.DUPLICATE_IDENTITY && reason !== DisconnectReason.CLIENT_INITIATED) {
          console.log('Попытка автоматического переподключения к LiveKit и обновления токена...')
          setTimeout(() => {
            if (!cancelled && voiceChannelId) {
              connectRoom(true)
            }
          }, 3000)
        }
      })

      connectRoom()

      teardown = () => {
        clearInterval(statsTimer)
        clearTimeout(qualityTimer)
        document.removeEventListener('visibilitychange', onVisibilityChange)
        document.removeEventListener('pointerdown', resumeAudioOnGesture)
        document.removeEventListener('touchstart', resumeAudioOnGesture)
        releaseWakeLock()
        room.disconnect()
        roomRef.current = null
      }
    })

    return () => {
      cancelled = true
      teardown()
      setSpeaking(new Set())
      setVideos([])
      setParticipants([])
      setPing(null)
      setQuality(null)
      setCameraOn(false)
      setScreenOn(false)
      setDeafened(false)
      setIsConnected(false)
      if (audioContainerRef.current) audioContainerRef.current.innerHTML = ''
    }
    // onConnectSuccess/onConnectError сознательно не в deps — см. комментарий у onConnectSuccessRef выше.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceChannelId, authToken, mediaSession])

  async function toggleMute() {
    const room = roomRef.current
    if (!room) return
    const next = !mutedRef.current
    try {
      await room.localParticipant.setMicrophoneEnabled(!next)
      setMuted(next)
      // включаем микрофон, будучи «оглушённым» → снимаем оглушение (возвращаем звук)
      if (!next && deafenedRef.current) {
        setOutputMuted(false)
        setDeafened(false)
      }
    } catch {
      /* игнорируем */
    }
  }

  // «Оглушить»: выключить входящий звук и микрофон разом (как кнопка наушников в Discord)
  async function toggleDeafen() {
    const room = roomRef.current
    if (!room) return
    const next = !deafenedRef.current
    setOutputMuted(next)
    setDeafened(next)
    try {
      await room.localParticipant.setMicrophoneEnabled(!next)
      setMuted(next)
    } catch {
      /* игнорируем */
    }
  }

  // Камера: вкл/выкл. Состояние придёт через LocalTrackPublished/Unpublished.
  async function toggleCamera() {
    const room = roomRef.current
    if (!room) return
    try {
      await room.localParticipant.setCameraEnabled(
        !cameraOnRef.current,
        camIdRef.current ? { deviceId: camIdRef.current } : undefined
      )
    } catch {
      /* нет камеры/прав — игнорируем */
    }
  }

  // Демонстрация экрана: вкл/выкл (пользователь может отменить выбор окна).
  async function toggleScreen() {
    const room = roomRef.current
    if (!room) return
    try {
      await room.localParticipant.setScreenShareEnabled(!screenOnRef.current)
    } catch {
      /* пользователь отменил выбор — игнорируем */
    }
  }

  return {
    muted,
    toggleMute,
    micError,
    audioContainerRef,
    speaking,
    cameraOn,
    toggleCamera,
    screenOn,
    toggleScreen,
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
    // Сторож заводки живёт только в TarnMedia; LiveKit — легаси-бэкенд, прод на своём SFU.
    feedbackGuard: false,
  }
}

// Порог активации голосом из UI (0..100%) в нормализованный RMS. Речь обычно
// даёт RMS ~0.05..0.2, поэтому 100% ≈ 0.25 (почти «кричать»), а мелкие проценты
// отсекают тихий фон между фразами.
function vadThresholdToRms(percent: number): number {
  return (Math.max(0, Math.min(100, percent)) / 100) * 0.25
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
  voiceTuning?: VoiceTuning
) {
  const ec = audioProcessing?.echoCancellation ?? true
  const ns = audioProcessing?.noiseSuppression ?? true
  const agc = audioProcessing?.autoGainControl ?? true
  const inputMode = voiceTuning?.inputMode ?? 'voice'
  const vadThreshold = voiceTuning?.vadThreshold ?? 0
  const micGain = voiceTuning?.micGain ?? 100
  const pttKey = voiceTuning?.pttKey ?? 'Space'
  // Итоговый режим гейта транспорта: рация / активация голосом / открытый микрофон.
  const transmitMode: TarnMediaTransmitMode = inputMode === 'ptt' ? 'ptt' : vadThreshold > 0 ? 'vad' : 'open'
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  // Сторож заводки приглушил входящий звук — показываем это пользователю.
  const [feedbackGuard, setFeedbackGuard] = useState(false)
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
      return JSON.parse(localStorage.getItem('userVolumes') || '{}')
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
  const audioContainerRef = useRef<HTMLDivElement>(null)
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
  const audioProcRef = useRef<AudioProcessing>({ echoCancellation: ec, noiseSuppression: ns, autoGainControl: agc })
  // Настройки микрофона держим в рефах: нужны при создании транспорта (в эффекте, не
  // зависящем от них) и для клавиши рации, не пересоздавая при этом коннект.
  const micGainRef = useRef(micGain)
  const transmitModeRef = useRef<TarnMediaTransmitMode>(transmitMode)
  const vadRmsRef = useRef(vadThresholdToRms(vadThreshold))
  const pttKeyRef = useRef(pttKey)
  const onConnectSuccessRef = useRef(onConnectSuccess)
  const onConnectErrorRef = useRef(onConnectError)

  useEffect(() => {
    onConnectSuccessRef.current = onConnectSuccess
    onConnectErrorRef.current = onConnectError
  }, [onConnectSuccess, onConnectError])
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
    setVolumes((previous) => {
      const next = { ...previous, [username]: volume }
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
    })
  }, [micId, spkId, camId])

  useEffect(() => {
    const next = { echoCancellation: ec, noiseSuppression: ns, autoGainControl: agc }
    const previous = audioProcRef.current
    audioProcRef.current = next
    const transport = transportRef.current
    if (!transport || (
      previous.echoCancellation === next.echoCancellation
      && previous.noiseSuppression === next.noiseSuppression
      && previous.autoGainControl === next.autoGainControl
    )) return
    transport.restartMicrophone(micIdRef.current, next).catch(() => {})
  }, [ec, ns, agc])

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
    let wakeLock: WakeLockSentinel | null = null

    setMuted(false)
    setMicError(false)
    setIsConnected(false)
    setSpeaking(new Set())
    setCameraOn(false)
    setScreenOn(false)
    setDeafened(false)
    setVideos([])
    setParticipants([])
    setPing(null)
    setQuality(null)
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

    function scheduleReconnect(lastError: Error) {
      if (cancelled || reconnectTimer) return
      reconnectAttempts += 1
      if (reconnectAttempts > 5) {
        onConnectErrorRef.current?.(new Error(`Не удалось восстановить звонок TarnMedia: ${lastError.message}`))
        return
      }
      reconnectTimer = setTimeout(async () => {
        reconnectTimer = null
        if (cancelled) return
        try {
          const fresh = await api.mediaSession(channelId, authToken) as MediaSession
          if (fresh.backend !== 'tarnmedia') throw new Error('Медиа-сервер сменился во время звонка')
          await startTransport(fresh)
        } catch (error) {
          scheduleReconnect(error instanceof Error ? error : new Error('Не удалось обновить медиа-сессию'))
        }
      }, 3000)
    }

    async function startTransport(session: TarnMediaSession) {
      if (cancelled) return
      const previous = transportRef.current
      previous?.close()

      let transport: TarnMediaTransport
      transport = new TarnMediaTransport(session, {
        micId: micIdRef.current,
        speakerId: spkIdRef.current,
        cameraId: camIdRef.current,
        audioProcessing: audioProcRef.current,
        micGain: micGainRef.current,
        // Android WebView does not reliably render a remote TarnMedia track
        // connected only to an AudioContext destination. Keep its native
        // HTMLAudioElement playback path; it is also resumed on each tap.
        webAudioMix: false,
        androidAudioPath: ANDROID_AUDIO_PATH,
        awaitCallAudioRoute: whenNativeCallAudioReady,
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
          setIsConnected(true)
          setQuality('excellent')
          setMicError(false)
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
          setIsConnected(false)
          setPing(null)
          setQuality('lost')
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
          if (!cancelled) setMicError(Boolean(error))
        },
        onError: (error) => console.warn('Ошибка сигналинга TarnMedia:', error),
      })
      transportRef.current = transport
      try {
        await transport.connect()
      } catch (error) {
        if (cancelled || transportRef.current !== transport) return
        transport.close()
        transportRef.current = null
        const normalized = error instanceof Error ? error : new Error('Неизвестная ошибка TarnMedia')
        if (everConnected) scheduleReconnect(normalized)
        else onConnectErrorRef.current?.(normalized)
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
    }
  }

  async function toggleDeafen() {
    const transport = transportRef.current
    if (!transport) return
    const next = !deafenedRef.current
    transport.setDeafened(next)
    setDeafened(next)
    await transport.setMuted(next)
    setMuted(next)
  }

  async function toggleCamera() {
    const transport = transportRef.current
    if (!transport) return
    try {
      await transport.setCameraEnabled(!cameraOnRef.current, camIdRef.current)
    } catch {
      // Missing permission/device is reflected by keeping cameraOn false.
    }
  }

  async function toggleScreen() {
    const transport = transportRef.current
    if (!transport) return
    try {
      await transport.setScreenEnabled(!screenOnRef.current)
    } catch {
      // The user may cancel the browser's screen picker.
    }
  }

  return {
    muted,
    toggleMute,
    micError,
    audioContainerRef,
    speaking,
    cameraOn,
    toggleCamera,
    screenOn,
    toggleScreen,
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
  voiceTuning?: VoiceTuning
) {
  const sessionKey = voiceChannelId ? `${voiceChannelId}\u0000${authToken}` : ''
  const [sessionState, setSessionState] = useState<{ key: string; session: MediaSession } | null>(null)
  const onConnectErrorRef = useRef(onConnectError)
  useEffect(() => { onConnectErrorRef.current = onConnectError }, [onConnectError])

  useEffect(() => {
    if (!voiceChannelId) return
    let cancelled = false
    api.mediaSession(voiceChannelId, authToken)
      .then((session: MediaSession) => {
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
  const livekit = useLiveKitVoice(
    session?.backend === 'livekit' ? voiceChannelId : null,
    authToken,
    session?.backend === 'livekit' ? session : null,
    micId,
    spkId,
    audioProcessing,
    camId,
    onConnectSuccess,
    onConnectError
  )
  const tarnmedia = useTarnMediaVoice(
    session?.backend === 'tarnmedia' ? voiceChannelId : null,
    authToken,
    session?.backend === 'tarnmedia' ? session : null,
    micId,
    spkId,
    audioProcessing,
    camId,
    onConnectSuccess,
    onConnectError,
    voiceTuning
  )
  return session?.backend === 'tarnmedia' ? tarnmedia : livekit
}

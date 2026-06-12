import { useEffect, useRef, useState } from 'react'
import {
  Room,
  RoomEvent,
  Track,
  ConnectionQuality,
  type RemoteTrack,
  type Participant,
  type LocalTrackPublication
} from 'livekit-client'
import { api } from './api'

// Видео-дорожка участника (камера или демонстрация экрана) для отрисовки в окне звонка
export interface CallVideo {
  id: string
  identity: string // username (часть до "__")
  source: 'camera' | 'screen'
  isLocal: boolean
  track: Track
}

// Голос на LiveKit: подключаемся к «комнате» (= голосовому каналу), публикуем
// микрофон, слушаем чужие аудио-дорожки. Всю WebRTC-работу берёт на себя
// LiveKit-сервер (SFU) — клиент общается только с ним, без P2P между участниками.
// Дополнительно: камера, демонстрация экрана, «оглушение», пинг (RTT) и качество связи.
export function useVoice(voiceChannelId: string | null, authToken: string, micId?: string, spkId?: string) {
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  const [speaking, setSpeaking] = useState<Set<string>>(new Set()) // username'ы тех, кто сейчас говорит
  const [cameraOn, setCameraOn] = useState(false)
  const [screenOn, setScreenOn] = useState(false)
  const [deafened, setDeafened] = useState(false) // «оглушить»: глушим и входящий звук, и микрофон
  const [videos, setVideos] = useState<CallVideo[]>([]) // активные видео-дорожки (камера/экран)
  const [ping, setPing] = useState<number | null>(null) // RTT в мс (сглаженный)
  const [quality, setQuality] = useState<ConnectionQuality | null>(null) // качество связи (наш участник)
  const roomRef = useRef<Room | null>(null)
  const audioContainerRef = useRef<HTMLDivElement>(null)
  const mutedRef = useRef(false)
  const cameraOnRef = useRef(false)
  const screenOnRef = useRef(false)
  const deafenedRef = useRef(false)
  const micIdRef = useRef<string | undefined>(micId)
  const spkIdRef = useRef<string | undefined>(spkId)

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

  // Заглушить/включить весь входящий звук (мьютим скрытые <audio>)
  function setOutputMuted(mute: boolean) {
    const c = audioContainerRef.current
    if (!c) return
    c.querySelectorAll('audio').forEach((el) => {
      ;(el as HTMLAudioElement).muted = mute
    })
  }

  // Смена устройств звука: обновляем рефы и применяем к активной комнате на лету
  useEffect(() => {
    micIdRef.current = micId
    spkIdRef.current = spkId
    const room = roomRef.current
    if (!room) return
    if (micId) room.switchActiveDevice('audioinput', micId).catch(() => {})
    if (spkId) room.switchActiveDevice('audiooutput', spkId).catch(() => {})
  }, [micId, spkId])

  useEffect(() => {
    if (!voiceChannelId) return
    let cancelled = false
    setMuted(false)
    setMicError(false)
    setCameraOn(false)
    setScreenOn(false)
    setDeafened(false)
    setVideos([])
    setPing(null)
    setQuality(null)

    const room = new Room()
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
          list.push({ id: pub.trackSid, identity: p.identity.split('__')[0], source, isLocal, track: t })
        })
      }
      collect(room.localParticipant, true)
      room.remoteParticipants.forEach((p) => collect(p, false))
      setVideos(list)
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

    // Появилась чужая аудио-дорожка — подключаем её к скрытому <audio>; видео — в список
    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach()
        el.autoplay = true
        el.muted = deafenedRef.current // при «оглушении» новые дорожки тоже молчат
        // Вывод в выбранный динамик (где поддерживается setSinkId — Chromium/Electron)
        if (spkIdRef.current) {
          const audioEl = el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }
          audioEl.setSinkId?.(spkIdRef.current)?.catch(() => {})
        }
        audioContainerRef.current?.appendChild(el)
      } else {
        refreshVideos()
      }
    })
    room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) track.detach().forEach((el) => el.remove())
      else refreshVideos()
    })
    room.on(RoomEvent.TrackMuted, () => refreshVideos())
    room.on(RoomEvent.TrackUnmuted, () => refreshVideos())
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
    // Кто сейчас говорит — для индикации (identity = "username__rand")
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      setSpeaking(new Set(speakers.map((p) => p.identity.split('__')[0])))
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
          const avg = pingSamples.reduce((a, b) => a + b, 0) / pingSamples.length
          setPing(Math.round(avg))
        }
      } catch {
        /* статистика недоступна — пропускаем тик */
      }
    }, 2000)

    ;(async () => {
      try {
        const { token, url } = await api.livekitToken(voiceChannelId, authToken)
        if (cancelled || !token) return
        await room.connect(url, token)
        if (micIdRef.current) await room.switchActiveDevice('audioinput', micIdRef.current).catch(() => {})
        if (spkIdRef.current) await room.switchActiveDevice('audiooutput', spkIdRef.current).catch(() => {})
        await room.localParticipant.setMicrophoneEnabled(!mutedRef.current)
        await acquireWakeLock()
      } catch (err) {
        console.error('Ошибка голоса (LiveKit):', err)
        if (!cancelled) setMicError(true)
      }
    })()

    return () => {
      cancelled = true
      clearInterval(statsTimer)
      clearTimeout(qualityTimer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      releaseWakeLock()
      room.disconnect()
      roomRef.current = null
      setSpeaking(new Set())
      setVideos([])
      setPing(null)
      setQuality(null)
      setCameraOn(false)
      setScreenOn(false)
      setDeafened(false)
      if (audioContainerRef.current) audioContainerRef.current.innerHTML = ''
    }
  }, [voiceChannelId, authToken])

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
      await room.localParticipant.setCameraEnabled(!cameraOnRef.current)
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
    ping,
    quality
  }
}

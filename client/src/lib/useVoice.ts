import { useEffect, useRef, useState } from 'react'
import { Room, RoomEvent, Track, type RemoteTrack, type Participant } from 'livekit-client'
import { api } from './api'

// Голос на LiveKit: подключаемся к «комнате» (= голосовому каналу), публикуем
// микрофон, слушаем чужие аудио-дорожки. Всю WebRTC-работу берёт на себя
// LiveKit-сервер (SFU) — клиент общается только с ним, без P2P между участниками.
export function useVoice(voiceChannelId: string | null, authToken: string, micId?: string, spkId?: string) {
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  const [speaking, setSpeaking] = useState<Set<string>>(new Set()) // username'ы тех, кто сейчас говорит
  const roomRef = useRef<Room | null>(null)
  const audioContainerRef = useRef<HTMLDivElement>(null)
  const mutedRef = useRef(false)
  const micIdRef = useRef<string | undefined>(micId)
  const spkIdRef = useRef<string | undefined>(spkId)

  useEffect(() => {
    mutedRef.current = muted
  }, [muted])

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

    const room = new Room()
    roomRef.current = room

    // --- Wake Lock: не даём экрану гаснуть во время звонка ---
    // На телефоне при блокировке экрана ОС приостанавливает микрофон: собеседника
    // перестаёт быть слышно, хотя из голосового канала он не выходил. Пока мы в
    // канале — держим экран включённым (где API поддерживается).
    let wakeLock: WakeLockSentinel | null = null
    async function acquireWakeLock() {
      if (cancelled || !('wakeLock' in navigator)) return
      try {
        wakeLock = await navigator.wakeLock.request('screen')
        // Систему может снять блокировку сама (например при сворачивании) — обнуляем ссылку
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

    // Появилась чужая аудио-дорожка — подключаем её к скрытому <audio>
    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach()
        el.autoplay = true
        // Вывод в выбранный динамик (где поддерживается setSinkId — Chromium/Electron)
        if (spkIdRef.current) {
          const audioEl = el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }
          audioEl.setSinkId?.(spkIdRef.current)?.catch(() => {})
        }
        audioContainerRef.current?.appendChild(el)
      }
    })
    room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      track.detach().forEach((el) => el.remove())
    })
    // Кто сейчас говорит — для индикации (identity = "username__rand")
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
      setSpeaking(new Set(speakers.map((p) => p.identity.split('__')[0])))
    })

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
      document.removeEventListener('visibilitychange', onVisibilityChange)
      releaseWakeLock()
      room.disconnect()
      roomRef.current = null
      setSpeaking(new Set())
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
    } catch {
      /* игнорируем */
    }
  }

  return { muted, toggleMute, micError, audioContainerRef, speaking }
}

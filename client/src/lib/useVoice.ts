import { useEffect, useRef, useState } from 'react'
import { Room, RoomEvent, Track, type RemoteTrack } from 'livekit-client'
import { api } from './api'

// Голос на LiveKit: подключаемся к «комнате» (= голосовому каналу), публикуем
// микрофон, слушаем чужие аудио-дорожки. Всю WebRTC-работу берёт на себя
// LiveKit-сервер (SFU) — клиент общается только с ним, без P2P между участниками.
export function useVoice(voiceChannelId: string | null, authToken: string) {
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  const roomRef = useRef<Room | null>(null)
  const audioContainerRef = useRef<HTMLDivElement>(null)
  const mutedRef = useRef(false)

  useEffect(() => {
    mutedRef.current = muted
  }, [muted])

  useEffect(() => {
    if (!voiceChannelId) return
    let cancelled = false
    setMuted(false)
    setMicError(false)

    const room = new Room()
    roomRef.current = room

    // Появилась чужая аудио-дорожка — подключаем её к скрытому <audio>
    room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach()
        el.autoplay = true
        audioContainerRef.current?.appendChild(el)
      }
    })
    room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      track.detach().forEach((el) => el.remove())
    })

    ;(async () => {
      try {
        const { token, url } = await api.livekitToken(voiceChannelId, authToken)
        if (cancelled || !token) return
        await room.connect(url, token)
        await room.localParticipant.setMicrophoneEnabled(!mutedRef.current)
      } catch (err) {
        console.error('Ошибка голоса (LiveKit):', err)
        if (!cancelled) setMicError(true)
      }
    })()

    return () => {
      cancelled = true
      room.disconnect()
      roomRef.current = null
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

  return { muted, toggleMute, micError, audioContainerRef }
}

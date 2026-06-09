import { useEffect, useRef, useState } from 'react'
import { getSocket } from './socket'

// STUN помогает узнать свой внешний адрес; TURN ретранслирует звук, когда прямое
// P2P-соединение не пробивается через NAT (наш TURN-сервер крутится на том же VPS).
const ICE: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    {
      urls: ['turn:voxgrid.duckdns.org:3478?transport=udp', 'turn:voxgrid.duckdns.org:3478?transport=tcp'],
      username: 'rudiscord',
      credential: 'r8Kp2mWq7xLv3nDt'
    }
  ]
}

interface SignalData {
  description?: RTCSessionDescriptionInit
  candidate?: RTCIceCandidateInit
}

// Управляет голосовым соединением: микрофон + WebRTC mesh со всеми в канале.
export function useVoice(voiceChannelId: string | null) {
  const [muted, setMuted] = useState(false)
  const [micError, setMicError] = useState(false)
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map())

  const localStreamRef = useRef<MediaStream | null>(null)
  const mutedRef = useRef(false)

  useEffect(() => {
    mutedRef.current = muted
  }, [muted])

  function toggleMute() {
    setMuted((m) => {
      const next = !m
      localStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next))
      return next
    })
  }

  useEffect(() => {
    if (!voiceChannelId) return
    const socket = getSocket()
    if (!socket) return

    let cancelled = false
    setMicError(false)
    const pcs = new Map<string, RTCPeerConnection>()
    const pending = new Map<string, RTCIceCandidateInit[]>()

    // Применить отложенные ICE-кандидаты (которые пришли до remoteDescription)
    function flush(peerId: string, pc: RTCPeerConnection) {
      const q = pending.get(peerId)
      if (q) {
        q.forEach((c) => pc.addIceCandidate(c).catch(() => {}))
        pending.delete(peerId)
      }
    }

    function createPC(peerId: string): RTCPeerConnection {
      const pc = new RTCPeerConnection(ICE)
      localStreamRef.current?.getTracks().forEach((t) => pc.addTrack(t, localStreamRef.current!))
      pc.onicecandidate = (e) => {
        if (e.candidate) socket!.emit('webrtc_signal', { to: peerId, data: { candidate: e.candidate } })
      }
      pc.ontrack = (e) => {
        const stream = e.streams[0]
        setRemoteStreams((prev) => new Map(prev).set(peerId, stream))
      }
      pcs.set(peerId, pc)
      return pc
    }

    // Я — звонящий: создаю offer для существующего участника
    async function callPeer(peerId: string) {
      const pc = createPC(peerId)
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      socket!.emit('webrtc_signal', { to: peerId, data: { description: pc.localDescription } })
    }

    // Входящий сигнал: offer / answer / ICE-кандидат
    async function onSignal({ from, data }: { from: string; data: SignalData }) {
      let pc = pcs.get(from)
      if (data.description) {
        if (data.description.type === 'offer') {
          if (!pc) pc = createPC(from)
          await pc.setRemoteDescription(data.description)
          flush(from, pc)
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          socket!.emit('webrtc_signal', { to: from, data: { description: pc.localDescription } })
        } else if (data.description.type === 'answer' && pc) {
          await pc.setRemoteDescription(data.description)
          flush(from, pc)
        }
      } else if (data.candidate) {
        if (pc && pc.remoteDescription) {
          await pc.addIceCandidate(data.candidate).catch(() => {})
        } else {
          const q = pending.get(from) ?? []
          q.push(data.candidate)
          pending.set(from, q)
        }
      }
    }

    // Сервер прислал список тех, кто уже в канале — звоним каждому
    function onPeers(peerIds: string[]) {
      peerIds.forEach((id) => callPeer(id))
    }

    // Кто-то вышел — закрываем соединение с ним
    function onPeerLeft({ socketId }: { socketId: string }) {
      pcs.get(socketId)?.close()
      pcs.delete(socketId)
      pending.delete(socketId)
      setRemoteStreams((prev) => {
        const m = new Map(prev)
        m.delete(socketId)
        return m
      })
    }

    socket.on('webrtc_signal', onSignal)
    socket.on('voice_peers', onPeers)
    socket.on('voice_peer_left', onPeerLeft)

    // Запрашиваем микрофон и только потом вступаем (чтобы в соединениях были аудио-дорожки)
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        localStreamRef.current = stream
        stream.getAudioTracks().forEach((t) => (t.enabled = !mutedRef.current))
        socket.emit('voice_join', voiceChannelId)
      })
      .catch((err) => {
        console.error('Не удалось получить микрофон:', err)
        if (!cancelled) setMicError(true)
      })

    return () => {
      cancelled = true
      socket.off('webrtc_signal', onSignal)
      socket.off('voice_peers', onPeers)
      socket.off('voice_peer_left', onPeerLeft)
      socket.emit('voice_leave')
      pcs.forEach((pc) => pc.close())
      pcs.clear()
      pending.clear()
      localStreamRef.current?.getTracks().forEach((t) => t.stop())
      localStreamRef.current = null
      setRemoteStreams(new Map())
    }
  }, [voiceChannelId])

  return { muted, toggleMute, micError, remoteStreams }
}

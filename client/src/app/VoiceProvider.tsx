import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { useVoice, type AudioProcessing, type CallParticipant } from '../lib/useVoice'
import { useAppCtx } from './AppContext'
import { useAppData, type PersonUser } from './AppData'

// Глобальное голосовое состояние новой оболочки: голосовые каналы (V1) + звонки друзьям (V2).
// Держит хук useVoice (LiveKit) и сокет-сигналинг звонков. Живёт в AppShell — голос/звонок
// не прерываются при переходах между страницами.

interface IncomingCall {
  from: PersonUser
  room: string
}
type CallStatus = 'outgoing' | 'active' | null

interface VoiceCtxValue {
  // голос-каналы
  voiceChannelId: string | null
  voiceLabel: string
  joinChannel: (channelId: string, label: string) => void
  leave: () => void
  // аудио-контролы
  muted: boolean
  toggleMute: () => void
  deafened: boolean
  toggleDeafen: () => void
  micError: boolean
  participants: CallParticipant[]
  speaking: Set<string>
  // звонки
  callPeer: PersonUser | null
  callStatus: CallStatus
  incomingCall: IncomingCall | null
  callNote: string
  callSeconds: number
  startCall: (peer: PersonUser) => void
  acceptCall: () => void
  declineCall: () => void
  hangUp: () => void
  inviteToCall: (friend: PersonUser) => void
}

const Ctx = createContext<VoiceCtxValue | null>(null)

export function useVoiceCtx(): VoiceCtxValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useVoiceCtx использован вне <VoiceProvider>')
  return v
}

function readAudioProcessing(): AudioProcessing {
  try {
    const s = JSON.parse(localStorage.getItem('audioProcessing') || '{}')
    return {
      echoCancellation: s.echoCancellation ?? true,
      noiseSuppression: s.noiseSuppression ?? true,
      autoGainControl: s.autoGainControl ?? true,
    }
  } catch {
    return { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  }
}

export function VoiceProvider({ children }: { children: ReactNode }) {
  const { token } = useAppCtx()
  const { socket } = useAppData()

  const [voiceChannelId, setVoiceChannelId] = useState<string | null>(null)
  const [voiceLabel, setVoiceLabel] = useState('')
  const [callPeer, setCallPeer] = useState<PersonUser | null>(null)
  const [callStatus, setCallStatus] = useState<CallStatus>(null)
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null)
  const [callNote, setCallNote] = useState('')
  const [callSeconds, setCallSeconds] = useState(0)

  const [micId] = useState(() => localStorage.getItem('micId') || '')
  const [spkId] = useState(() => localStorage.getItem('spkId') || '')
  const [audioProcessing] = useState<AudioProcessing>(readAudioProcessing)

  const v = useVoice(voiceChannelId, token, micId || undefined, spkId || undefined, audioProcessing)
  const participants = v.participants

  const endCallLocal = useCallback(() => {
    setVoiceChannelId(null)
    setCallPeer(null)
    setCallStatus(null)
  }, [])

  // --- голосовые каналы ---
  function joinChannel(channelId: string, label: string) {
    socket?.emit('voice_join', channelId)
    setVoiceChannelId(channelId)
    setVoiceLabel(label)
  }
  function leave() {
    socket?.emit('voice_leave')
    setVoiceChannelId(null)
    setVoiceLabel('')
  }

  // --- звонки: сигналинг (приём) ---
  useEffect(() => {
    if (!socket) return
    const onRinging = ({ room }: { room: string }) => setVoiceChannelId(room) // зашли в комнату, ждём ответа
    const onAccepted = () => setCallStatus('active')
    const onDeclined = () => {
      endCallLocal()
      setCallNote('Звонок отклонён')
    }
    const onUnavailable = () => {
      endCallLocal()
      setCallNote('Пользователь не в сети')
    }
    const onIncoming = (payload: IncomingCall) => setIncomingCall(payload)
    const onCanceled = () => setIncomingCall(null)
    const onEnded = () => endCallLocal()

    socket.on('call_ringing', onRinging)
    socket.on('call_accepted', onAccepted)
    socket.on('call_declined', onDeclined)
    socket.on('call_unavailable', onUnavailable)
    socket.on('incoming_call', onIncoming)
    socket.on('call_canceled', onCanceled)
    socket.on('call_ended', onEnded)
    return () => {
      socket.off('call_ringing', onRinging)
      socket.off('call_accepted', onAccepted)
      socket.off('call_declined', onDeclined)
      socket.off('call_unavailable', onUnavailable)
      socket.off('incoming_call', onIncoming)
      socket.off('call_canceled', onCanceled)
      socket.off('call_ended', onEnded)
    }
  }, [socket, endCallLocal])

  // Заметка о звонке («отклонён»/«не в сети») гаснет сама
  useEffect(() => {
    if (!callNote) return
    const t = setTimeout(() => setCallNote(''), 4000)
    return () => clearTimeout(t)
  }, [callNote])

  // Таймер длительности активного разговора
  useEffect(() => {
    if (callStatus !== 'active') {
      setCallSeconds(0)
      return
    }
    const t = setInterval(() => setCallSeconds((s) => s + 1), 1000)
    return () => clearInterval(t)
  }, [callStatus])

  // --- звонки: действия ---
  const startCall = useCallback(
    (peer: PersonUser) => {
      if (voiceChannelId && !callPeer) socket?.emit('voice_leave') // выйти из голосового канала, если был
      socket?.emit('call_invite', { toUserId: peer.id })
      setCallPeer(peer)
      setCallStatus('outgoing')
      setCallNote('')
    },
    [socket, voiceChannelId, callPeer]
  )
  const acceptCall = useCallback(() => {
    if (!incomingCall) return
    const { from, room } = incomingCall
    setVoiceChannelId(room)
    setCallPeer(from)
    setCallStatus('active')
    socket?.emit('call_accept', { toUserId: from.id })
    setIncomingCall(null)
  }, [socket, incomingCall])
  const declineCall = useCallback(() => {
    if (!incomingCall) return
    socket?.emit('call_decline', { toUserId: incomingCall.from.id })
    setIncomingCall(null)
  }, [socket, incomingCall])
  const hangUp = useCallback(() => {
    if (callPeer) {
      if (callStatus === 'outgoing') socket?.emit('call_cancel', { toUserId: callPeer.id })
      else if (participants.length <= 2) socket?.emit('call_end', { toUserId: callPeer.id })
    }
    endCallLocal()
  }, [socket, callPeer, callStatus, participants.length, endCallLocal])
  const inviteToCall = useCallback(
    (friend: PersonUser) => {
      if (!voiceChannelId) return
      socket?.emit('call_invite', { toUserId: friend.id, room: voiceChannelId })
    },
    [socket, voiceChannelId]
  )

  const value: VoiceCtxValue = {
    voiceChannelId,
    voiceLabel,
    joinChannel,
    leave,
    muted: v.muted,
    toggleMute: v.toggleMute,
    deafened: v.deafened,
    toggleDeafen: v.toggleDeafen,
    micError: v.micError,
    participants,
    speaking: v.speaking,
    callPeer,
    callStatus,
    incomingCall,
    callNote,
    callSeconds,
    startCall,
    acceptCall,
    declineCall,
    hangUp,
    inviteToCall,
  }

  return (
    <Ctx.Provider value={value}>
      {children}
      <div ref={v.audioContainerRef} style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }} aria-hidden />
    </Ctx.Provider>
  )
}

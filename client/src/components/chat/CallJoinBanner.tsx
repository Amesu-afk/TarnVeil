import { useVoiceCtx } from '../../app/VoiceProvider'
import { Icon } from '../ui/Icon'
import './callJoinBanner.css'

export default function CallJoinBanner({ peerId, groupId }: { peerId?: string; groupId?: string }) {
  const voice = useVoiceCtx()
  const call = voice.availableCalls?.find(call => groupId ? call.groupId === groupId : !call.groupId && call.peerId === peerId)
  if (!call) return null
  const current = voice.callPeer && voice.voiceChannelId === call.room
  return (
    <div className="call-join-banner" role="region" aria-label="Звонок продолжается">
      <Icon name="phone" size={20} />
      <div className="call-join-banner-info">
        <strong>Звонок продолжается</strong>
        <span>Участников: {call.participants}</span>
      </div>
      <button
        type="button"
        disabled={!!voice.joiningCallRoom || (!!voice.callPeer && !current)}
        onClick={() => voice.joinCall(call.room)}
      >
        {voice.joiningCallRoom === call.room ? 'Подключаемся…' : current ? 'Открыть звонок' : 'Присоединиться'}
      </button>
    </div>
  )
}

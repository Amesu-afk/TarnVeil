import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { useAppData } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'

// Модалка входящего звонка (глобальная, поверх всего).
export default function IncomingCall() {
  const v = useVoiceCtx()
  const { nameOf } = useAppData()
  if (!v.incomingCall) return null
  const from = v.incomingCall.from

  return (
    <div className="incall-overlay">
      <div className="incall">
        <span className="incall-avatar-wrap">
          <Avatar name={nameOf(from)} url={from.avatarUrl} size={72} className="incall-avatar" />
        </span>
        <div className="incall-title">Входящий звонок</div>
        <div className="incall-name">{nameOf(from)}</div>
        <div className="incall-actions">
          <button className="incall-decline" onClick={v.declineCall}>
            <Icon name="leave" size={18} /> Отклонить
          </button>
          <button className="incall-accept" onClick={v.acceptCall}>
            <Icon name="phone" size={18} /> Принять
          </button>
        </div>
      </div>
    </div>
  )
}

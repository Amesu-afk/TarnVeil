import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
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
    <Modal ariaLabel="Входящий звонок" onClose={v.declineCall} portal
      overlayClassName="incall-overlay" className="incall"
      closeOnBackdrop={false} showCloseButton={false}>
        <span className="incall-avatar-wrap">
          <Avatar name={nameOf(from)} url={from.avatarUrl} size={72} className="incall-avatar" />
        </span>
        <div className="incall-title">Входящий звонок</div>
        <div className="incall-name">{nameOf(from)}</div>
        {/* Браузер блокирует автоплей до первого жеста: без этой кнопки звонок
            приходил бы молча. Клик и разблокирует звук, и запускает рингтон. */}
        {v.ringtoneBlocked && (
          <button type="button" className="incall-sound-hint" onClick={v.retryRingtone}>
            Включить звонок
          </button>
        )}
        <div className="incall-actions">
          <button className="incall-decline" onClick={v.declineCall}>
            <Icon name="leave" size={18} /> Отклонить
          </button>
          <button className="incall-accept" onClick={v.acceptCall}>
            <Icon name="phone" size={18} /> Принять
          </button>
        </div>
    </Modal>
  )
}

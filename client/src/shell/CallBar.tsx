import { useState } from 'react'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { useAppData } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useCallDuration } from '../hooks/useCallDuration'
import { formatDuration } from '../lib/format'


// Плавающая плашка звонка (как голос-бар, но для звонка другу/группе) + заметка о звонке.
export default function CallBar() {
  const v = useVoiceCtx()
  const seconds = useCallDuration(v.callStartedAt)
  const { nameOf, friends } = useAppData()
  const [addOpen, setAddOpen] = useState(false)

  if (!v.callPeer) {
    if (v.callNote) return (
      <div
        className={cx('voice-note call-note', v.callNote === 'Звонок завершён' && 'ended')}
        role="status"
        aria-atomic="true"
      >
        <span className="call-note-icon" aria-hidden="true"><Icon name="phone" size={20} /></span>
        <span>{v.callNote}</span>
      </div>
    )
    return null
  }
  // Когда звонок развёрнут — его рисует полноэкранный CallScreen, плашку прячем.
  if (v.callExpanded) return null

  const isGroup = v.participants.length > 2
  const title = isGroup ? `Групповой звонок · ${v.participants.length}` : nameOf(v.callPeer)
  const status = v.callStatus === 'outgoing' ? 'Звоним…' : v.callStatus === 'waiting' ? 'Ожидаем участников…' : formatDuration(seconds)
  const inCall = new Set(v.participants.map((p) => p.username))
  const addable = friends.filter((f) => !inCall.has(f.username))

  return (
    <div className="voice-float call">
      <button className="voice-float-main" onClick={() => v.setCallExpanded(true)} title="Развернуть звонок">
        <Avatar name={nameOf(v.callPeer)} url={v.callPeer.avatarUrl} size={36} />
        <div className="voice-float-info">
          <span className="voice-float-status call-title">{title}</span>
          <span className="voice-float-label">{status}</span>
        </div>
      </button>
      <div className="voice-float-actions">
        {!v.micError && (
          <button
            className={cx('voice-float-btn', v.muted && 'off')}
            onClick={v.toggleMute}
            title={v.muted ? 'Включить микрофон' : 'Выключить микрофон'}
          >
            <Icon name={v.muted ? 'mic-off' : 'mic'} size={18} />
          </button>
        )}
        <button
          className={cx('voice-float-btn', v.deafened && 'off')}
          onClick={v.toggleDeafen}
          title={v.deafened ? 'Включить звук' : 'Заглушить звук'}
        >
          <Icon name={v.deafened ? 'deafen' : 'headphones'} size={18} />
        </button>
        <button className="voice-float-btn" onClick={() => setAddOpen(true)} title="Добавить в звонок">
          <Icon name="user-plus" size={18} />
        </button>
        <button className="voice-float-btn leave" onClick={v.hangUp} title="Завершить звонок">
          <Icon name="leave" size={18} />
        </button>
      </div>

      {addOpen && (
        <Modal title="Добавить в звонок" onClose={() => setAddOpen(false)}>
          <div className="ms-new-list">
            {addable.length === 0 ? (
              <div className="ms-new-empty">Все друзья уже в звонке или их пока нет</div>
            ) : (
              addable.map((f) => (
                <button
                  key={f.id}
                  className="ms-new-item"
                  onClick={() => {
                    v.inviteToCall(f)
                    setAddOpen(false)
                  }}
                >
                  <Avatar name={nameOf(f)} url={f.avatarUrl} size={36} />
                  <span>{nameOf(f)}</span>
                </button>
              ))
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}

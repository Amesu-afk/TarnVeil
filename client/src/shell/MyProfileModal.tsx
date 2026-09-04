import { useRef, useState, type ChangeEvent } from 'react'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import AvatarCropModal from '../components/AvatarCropModal'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { api } from '../lib/net/api'
import { MAX_IMAGE_UPLOAD_BYTES, imageTooLargeMessage } from '../lib/uploadLimits'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import './my-profile.css'

// Карточка «Мой профиль»: то же, что видно о себе в правой панели «Главной», но крупно —
// обложка, аватар, логин, статус, «О себе» и дата регистрации. Редактирование ника,
// и «о себе» живёт в настройках; аватар можно сменить прямо в карточке.
export default function MyProfileModal({ onClose, onEdit }: { onClose: () => void; onEdit: () => void }) {
  const { user, token, onUserUpdate } = useAppCtx()
  const { statusOf, setStatus } = useAppData()

  const name = user.displayName || user.username
  const myStatus = statusOf(user.id) || ''
  const [statusDraft, setStatusDraft] = useState(myStatus)
  const [editingStatus, setEditingStatus] = useState(false)
  const avatarInput = useRef<HTMLInputElement>(null)
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarError, setAvatarError] = useState('')

  function pickAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setAvatarError('')
    setAvatarCropFile(file)
  }

  async function uploadAvatar(file: File) {
    setAvatarCropFile(null)
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setAvatarError(imageTooLargeMessage)
      return
    }
    setAvatarBusy(true)
    setAvatarError('')
    try {
      const uploaded = await api.uploadFile(file, token)
      const result = await api.setAvatar(uploaded.url, token)
      onUserUpdate(result.user)
    } catch (error) {
      setAvatarError(error instanceof Error ? error.message : 'Не удалось загрузить аватар')
    } finally {
      setAvatarBusy(false)
    }
  }

  function commitStatus() {
    setEditingStatus(false)
    const next = statusDraft.trim()
    if (next === myStatus) return
    void setStatus(next).catch(() => setStatusDraft(myStatus))
  }

  // «В TarnVeil с …». createdAt появился в /auth/me позже самих аккаунтов в кеше вкладки —
  // если его нет, строку целиком не показываем, а не рисуем «Invalid Date».
  const joined = user.createdAt
    ? // ru-RU дописывает « г.» — в карточке это лишний шум, дата и так читается.
      new Date(user.createdAt)
        .toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
        .replace(/\s*г\.$/, '')
    : null

  // На время обрезки заменяем карточку, чтобы Escape закрывал только редактор.
  if (avatarCropFile) {
    return (
      <AvatarCropModal
        file={avatarCropFile}
        onClose={() => setAvatarCropFile(null)}
        onApply={(file) => void uploadAvatar(file)}
      />
    )
  }

  return (
    <Modal title="Мой профиль" onClose={onClose} width={380} className="mp-modal" overlayClassName="mp-overlay" portal>
      <div className="mp-cover" />
      <input ref={avatarInput} type="file" accept="image/*" hidden onChange={pickAvatar} />
      <div className="mp-avatar-wrap">
        <button
          type="button"
          className="mp-avatar-edit"
          title="Изменить аватар"
          aria-label="Изменить аватар"
          disabled={avatarBusy}
          aria-busy={avatarBusy}
          onClick={() => avatarInput.current?.click()}
        >
          <Avatar name={name} url={user.avatarUrl} size={96} />
          <span className="mp-avatar-edit-hint" aria-hidden="true"><Icon name="edit" size={22} /></span>
        </button>
        <span className={cx('mp-dot', user.dndEnabled && 'dnd')} />
      </div>
      {avatarBusy && <div className="mp-avatar-message" role="status">Загружаем аватар…</div>}
      {avatarError && <div className="mp-avatar-message error" role="alert">{avatarError}</div>}

      <div className="mp-name">{name}</div>
      <div className="mp-line">
        <span className="mp-login">@{user.username}</span>
        <span className={cx('mp-presence', user.dndEnabled && 'dnd')}>
          <i /> {user.dndEnabled ? 'Не беспокоить' : 'В сети'}
        </span>
      </div>

      <div className="mp-status">
        <Icon name="smile" size={16} />
        {editingStatus ? (
          <input
            className="mp-status-input"
            autoFocus
            value={statusDraft}
            maxLength={80}
            placeholder="Чем занят?"
            onChange={(e) => setStatusDraft(e.target.value)}
            onBlur={commitStatus}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                setStatusDraft(myStatus)
                setEditingStatus(false)
              }
            }}
          />
        ) : (
          <span className={cx('mp-status-text', !myStatus && 'empty')}>{myStatus || 'Статус не задан'}</span>
        )}
        <button className="mp-status-edit" title="Изменить статус" onClick={() => setEditingStatus(true)}>
          <Icon name="edit" size={15} />
        </button>
      </div>

      <div className="mp-block">
        <div className="mp-block-label">О себе</div>
        {user.bio ? (
          <p className="mp-bio">{user.bio}</p>
        ) : (
          <p className="mp-bio empty">Пока пусто — расскажите о себе в настройках профиля</p>
        )}
      </div>

      {joined && (
        <div className="mp-block">
          <div className="mp-block-label">В TarnVeil с</div>
          <div className="mp-joined">{joined}</div>
        </div>
      )}

      <button className="mp-edit primary" onClick={onEdit}>
        <Icon name="edit" size={17} /> Редактировать профиль
      </button>
    </Modal>
  )
}

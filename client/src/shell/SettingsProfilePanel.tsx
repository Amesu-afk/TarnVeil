import { useRef, useState, type ChangeEvent } from 'react'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import AvatarCropModal from '../components/AvatarCropModal'
import { Icon } from '../components/ui/Icon'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { api } from '../lib/net/api'
import { copyText, cx } from '../lib/ui'
import { MAX_IMAGE_UPLOAD_BYTES, imageTooLargeMessage } from '../lib/uploadLimits'

// Готовые статусы. Значение — то, что увидят другие (с эмодзи, как было), подпись —
// короткая, под плитку на телефоне; на десктопе плиток нет и показывается значение.
const STATUS_PRESETS = [
  { value: '🎮 Играю', label: 'Играю', icon: 'play' },
  { value: '🎧 Слушаю музыку', label: 'Музыка', icon: 'headphones' },
  { value: '💻 Работаю', label: 'Работаю', icon: 'monitor' },
  { value: '😴 Отдыхаю', label: 'Отдыхаю', icon: 'sun' },
]

// Вкладка «Профиль»: шапка с аватаром, личные данные и статус одной кнопкой
// сохранения внизу. Вынесена из SettingsModal целиком; свой статус сообщения
// показывается внутри панели (раньше — общий под всеми вкладками).
export default function SettingsProfilePanel() {
  const { user, token, onUserUpdate } = useAppCtx()
  const { statusOf, setStatus } = useAppData()

  const [nick, setNick] = useState(user.displayName || '')
  const [bio, setBio] = useState(user.bio || '')
  const [profileBusy, setProfileBusy] = useState(false)
  const [statusDraft, setStatusDraft] = useState(() => statusOf(user.id) || '')
  const [msg, setMsg] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null)
  const avatarInput = useRef<HTMLInputElement>(null)

  const [loginRevealed, setLoginRevealed] = useState(false)
  const [loginCopied, setLoginCopied] = useState(false)

  // «Профиль» сохраняется одной кнопкой внизу. Шлём только то, что реально
  // изменилось: иначе одно нажатие всегда уходило бы двумя запросами и
  // перезаписывало статус, которого никто не трогал.
  const nickChanged = nick.trim() !== (user.displayName || '')
  const bioChanged = bio.trim() !== (user.bio || '')
  const statusChanged = statusDraft.trim() !== (statusOf(user.id) || '')
  const profileDirty = nickChanged || bioChanged || statusChanged

  async function saveProfile() {
    if (!profileDirty || profileBusy) return
    setProfileBusy(true)
    setMsg('')
    try {
      if (nickChanged) {
        const d = await api.changeDisplayName(nick.trim(), token)
        onUserUpdate(d.user)
      }
      if (bioChanged) {
        const d = await api.changeBio(bio.trim(), token)
        onUserUpdate(d.user)
      }
      if (statusChanged) await setStatus(statusDraft.trim())
      setMsg('Изменения сохранены ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить изменения')
    } finally {
      setProfileBusy(false)
    }
  }

  function pickAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setAvatarCropFile(file)
  }
  async function uploadAvatar(file: File) {
    setAvatarCropFile(null)
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setMsg(imageTooLargeMessage)
      return
    }
    setAvatarBusy(true)
    setMsg('')
    try {
      const up = await api.uploadFile(file, token)
      const d = await api.setAvatar(up.url, token)
      onUserUpdate(d.user)
    } catch (e2) {
      setMsg(e2 instanceof Error ? e2.message : 'Не удалось загрузить аватар')
    } finally {
      setAvatarBusy(false)
    }
  }
  async function removeAvatar() {
    setAvatarBusy(true)
    setMsg('')
    try {
      const d = await api.setAvatar(null, token)
      onUserUpdate(d.user)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось убрать аватар')
    } finally {
      setAvatarBusy(false)
    }
  }

  return (
    <>
      <div className="settings-panel prof-m">
        <input ref={avatarInput} type="file" accept="image/*" style={{ display: 'none' }} onChange={pickAvatar} />

        <div className="prof-m-head">
          <ExpandableAvatar name={user.displayName || user.username} url={user.avatarUrl} size={72} />
          <div className="prof-m-id">
            <div className="prof-m-name">{user.displayName || user.username}</div>
            {user.isGuest && <div className="prof-m-sub">Гостевой аккаунт</div>}
          </div>
          <div className="prof-m-head-actions">
            <button
              type="button"
              className="prof-m-edit"
              onClick={() => avatarInput.current?.click()}
              disabled={avatarBusy}
            >
              <Icon name="edit" size={15} />
              {avatarBusy ? 'Загрузка…' : 'Изменить'}
            </button>
            {/* Удаление аватара в макете не нарисовано, но терять его нельзя:
                иначе поставленную картинку с телефона уже не снять. */}
            {user.avatarUrl && (
              <button type="button" className="prof-m-remove" onClick={removeAvatar} disabled={avatarBusy}>
                <Icon name="trash" size={15} />
                Убрать
              </button>
            )}
          </div>
        </div>

        <section className="prof-m-card">
          <h4 className="prof-m-card-head">
            <Icon name="friends" size={17} /> Личные данные
          </h4>
          <div className="prof-m-cell">
            <label className="prof-m-cell-label" htmlFor="prof-m-nick">
              Отображаемое имя
            </label>
            <input
              id="prof-m-nick"
              className="prof-m-cell-input"
              value={nick}
              onChange={(e) => setNick(e.target.value)}
              placeholder={user.username}
              maxLength={32}
            />
          </div>
          <div className="prof-m-cell">
            <span className="prof-m-cell-label">Ваш логин</span>
            <span className="prof-m-cell-value">{loginRevealed ? user.username : 'Логин скрыт'}</span>
            <button
              type="button"
              className="prof-m-cell-act"
              aria-label="Показать и скопировать логин"
              onClick={async () => {
                const ok = await copyText(user.username)
                setLoginRevealed(true)
                setLoginCopied(ok)
                if (!ok) setMsg('Не удалось скопировать — выделите логин и скопируйте вручную')
              }}
            >
              <Icon name={loginCopied ? 'check' : 'copy'} size={18} />
            </button>
          </div>
          <div className="prof-m-cell prof-m-cell-stack">
            <label className="prof-m-cell-label" htmlFor="prof-m-bio">
              О себе
            </label>
            <textarea
              id="prof-m-bio"
              className="prof-m-cell-area"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Пара строк о себе — их видно в карточке профиля"
              maxLength={300}
              rows={3}
            />
          </div>
        </section>

        <section className="prof-m-card">
          <h4 className="prof-m-card-head">
            <Icon name="smile" size={17} /> Статус
          </h4>
          <input
            className="prof-m-status"
            aria-label="Статус"
            value={statusDraft}
            onChange={(e) => setStatusDraft(e.target.value)}
            placeholder="Чем занят?"
            maxLength={80}
          />
          <div className="prof-m-tiles">
            {STATUS_PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                className={cx('prof-m-tile', statusDraft === p.value && 'active')}
                // Повторное нажатие снимает выбор — это и есть «очистить»,
                // отдельной кнопки для него в макете нет.
                onClick={() => setStatusDraft(statusDraft === p.value ? '' : p.value)}
                aria-pressed={statusDraft === p.value}
              >
                <Icon name={p.icon} size={20} />
                <span>{p.label}</span>
              </button>
            ))}
          </div>
        </section>

        <button
          type="button"
          className="prof-m-save"
          onClick={() => void saveProfile()}
          disabled={!profileDirty || profileBusy}
        >
          <Icon name="check" size={18} />
          {profileBusy ? 'Сохраняем…' : 'Сохранить изменения'}
        </button>
        {msg && <div className="add-friend-msg" style={{ marginTop: 10 }}>{msg}</div>}
      </div>
      {avatarCropFile && (
        <AvatarCropModal
          file={avatarCropFile}
          onClose={() => setAvatarCropFile(null)}
          onApply={(file) => void uploadAvatar(file)}
        />
      )}
    </>
  )
}

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import AvatarCropModal from '../components/AvatarCropModal'
import { Icon } from '../components/ui/Icon'
import { api, appOrigin } from '../lib/api'
import { rewrapForNewPassword } from '../lib/e2ee'
import { cx } from '../lib/ui'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useAndroidUpdate } from '../components/AndroidUpdatePrompt'

interface AdminUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  serverCount?: number
  messageCount?: number
}

type SettingsTab = 'profile' | 'voice' | 'notifications' | 'privacy' | 'updates' | 'account'

// Навигация — только текст (без иконок): у активного пункта акцентная полоса слева.
// sub — подзаголовок в шапке активного раздела.
const TABS: { id: SettingsTab; label: string; sub: string }[] = [
  { id: 'profile', label: 'Профиль', sub: 'Как вас видят другие' },
  { id: 'voice', label: 'Голос и звук', sub: 'Устройства и обработка микрофона' },
  { id: 'notifications', label: 'Уведомления', sub: 'Что присылать в push' },
  { id: 'privacy', label: 'Приватность', sub: 'Блокировки и данные' },
  { id: 'updates', label: 'Обновление', sub: 'Проверка версии и установка Android' },
  { id: 'account', label: 'Аккаунт', sub: 'Пароль, сессия и удаление' },
]

// Настройки аккаунта, разбитые на вкладки (навигация слева, как в Discord):
// профиль, голос и звук, уведомления, приватность, аккаунт.
// Открывается из меню аккаунта (десктоп — TopNav, мобилка — шапка «Главной»).
export default function SettingsModal({ onClose }: { onClose: () => void }) {
  const { user, token, onUserUpdate, onLogout, onTokenUpdate } = useAppCtx()
  const { statusOf, setStatus } = useAppData()
  const voice = useVoiceCtx()
  const androidUpdate = useAndroidUpdate()
  const nav = useNavigate()

  const [tab, setTab] = useState<SettingsTab>('profile')

  const [nick, setNick] = useState(user.displayName || '')
  const [statusDraft, setStatusDraft] = useState(() => statusOf(user.id) || '')
  const [msg, setMsg] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null)
  const avatarInput = useRef<HTMLInputElement>(null)

  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [spks, setSpks] = useState<MediaDeviceInfo[]>([])

  const [pwCur, setPwCur] = useState('')
  const [pwNew, setPwNew] = useState('')
  const [pwMsg, setPwMsg] = useState('')

  const [blocked, setBlocked] = useState<AdminUser[] | null>(null)

  const [delOpen, setDelOpen] = useState(false)
  const [delPw, setDelPw] = useState('')
  const [delMsg, setDelMsg] = useState('')
  const [delBusy, setDelBusy] = useState(false)
  const [updateMessage, setUpdateMessage] = useState('')

  // Сообщение-результат относится к конкретному действию — при смене вкладки убираем
  function switchTab(next: SettingsTab) {
    setTab(next)
    setMsg('')
  }

  // Списки устройств нужны только на вкладке звука: кратко берём микрофон, чтобы
  // получить названия (без доступа список пуст). Раньше это делалось при каждом
  // открытии настроек — теперь только когда реально смотришь настройки звука.
  useEffect(() => {
    if (tab !== 'voice') return
    let alive = true
    ;(async () => {
      try {
        await navigator.mediaDevices
          ?.getUserMedia({ audio: true })
          .then((s) => s.getTracks().forEach((t) => t.stop()))
          .catch(() => {})
        const devs = await navigator.mediaDevices.enumerateDevices()
        if (!alive) return
        setMics(devs.filter((d) => d.kind === 'audioinput'))
        setSpks(devs.filter((d) => d.kind === 'audiooutput'))
      } catch {
        /* устройства недоступны — оставим пусто */
      }
    })()
    return () => {
      alive = false
    }
  }, [tab])

  // Заблокированные подгружаются сами при заходе на вкладку приватности
  useEffect(() => {
    if (tab !== 'privacy' || blocked !== null) return
    api
      .listBlocks(token)
      .then((r) => setBlocked(r.blocked))
      .catch(() => setBlocked([]))
  }, [tab, blocked, token])

  async function saveNick() {
    setMsg('')
    try {
      const d = await api.changeDisplayName(nick.trim(), token)
      onUserUpdate(d.user)
      setMsg('Имя сохранено ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить имя')
    }
  }

  async function saveStatus(value?: string) {
    const nextStatus = (value ?? statusDraft).trim()
    setMsg('')
    try {
      await setStatus(nextStatus)
      setMsg(nextStatus ? 'Статус обновлён ✓' : 'Статус очищен ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось обновить статус')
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

  const ap = voice.audioProcessing
  function toggleProc(key: keyof typeof ap) {
    voice.setAudioProcessing({ ...ap, [key]: !ap[key] })
  }

  async function toggleNotifPref(key: 'notifyDm' | 'notifyMention' | 'notifyCall' | 'dndEnabled') {
    try {
      const d = await api.updateNotificationPrefs({ [key]: !user[key] }, token)
      onUserUpdate(d.user)
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Не удалось сохранить настройки уведомлений')
    }
  }

  async function submitPw(e: FormEvent) {
    e.preventDefault()
    if (pwNew.length < 6) {
      setPwMsg('Новый пароль — минимум 6 символов')
      return
    }
    setPwMsg('')
    try {
      const res = await api.changePassword(pwCur, pwNew, token)
      // Сервер увеличил sessionVersion (отзыв старых токенов на других устройствах) и
      // выдал новый — сохраняем его, иначе эта же сессия вылетит на следующем запросе.
      if (res?.token) onTokenUpdate(res.token)
      // Перешифровать приватный ключ E2EE под новый пароль, иначе после следующего входа
      // его нельзя будет расшифровать и старая переписка станет недоступна на новых устройствах.
      await rewrapForNewPassword(pwNew)
      setPwMsg('Пароль изменён ✓')
      setPwCur('')
      setPwNew('')
    } catch (e2) {
      setPwMsg(e2 instanceof Error ? e2.message : 'Не удалось сменить пароль')
    }
  }

  async function unblock(id: string) {
    try {
      await api.unblockUser(id, token)
      setBlocked((prev) => prev?.filter((u) => u.id !== id) ?? null)
    } catch {
      /* игнор */
    }
  }
  async function doDeleteAccount(e: FormEvent) {
    e.preventDefault()
    if (!delPw || delBusy) return
    setDelBusy(true)
    setDelMsg('')
    try {
      await api.deleteAccount(delPw, token)
      onLogout() // аккаунта больше нет — выходим на экран входа
    } catch (e2) {
      setDelMsg(e2 instanceof Error ? e2.message : 'Не удалось удалить аккаунт')
      setDelBusy(false)
    }
  }

  const activeMeta = TABS.find((t) => t.id === tab)!

  async function checkAndroidUpdate() {
    setUpdateMessage('')
    const result = await androidUpdate.checkForUpdates(true)
    if (result === 'available') setUpdateMessage('Найдена новая версия — открылось окно обновления.')
    if (result === 'current') setUpdateMessage('У вас установлена последняя версия TarnVeil.')
    if (result === 'unsupported') setUpdateMessage('Проверка APK доступна только в приложении TarnVeil для Android.')
    if (result === 'error') setUpdateMessage(androidUpdate.error || 'Не удалось проверить обновления. Повторите позже.')
  }

  return (
    <>
      <Modal title="Настройки" onClose={onClose} width={720} className="settings-modal">
      <div className="settings-layout">
        <nav className="settings-nav">
          {TABS.map((t) => (
            <button
              type="button"
              key={t.id}
              className={cx('settings-nav-btn', tab === t.id && 'active')}
              onClick={() => switchTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="settings-content">
          <header className="settings-head">
            <h3>{activeMeta.label}</h3>
            <p>{activeMeta.sub}</p>
          </header>

          {tab === 'profile' && (
            <div className="settings-panel">
              <label className="settings-label">Аватар</label>
              <div className="settings-av-wrap">
                <ExpandableAvatar name={user.displayName || user.username} url={user.avatarUrl} size={64} />
                <div className="settings-av-actions">
                  <input ref={avatarInput} type="file" accept="image/*" style={{ display: 'none' }} onChange={pickAvatar} />
                  <button type="button" className="primary small" onClick={() => avatarInput.current?.click()} disabled={avatarBusy}>
                    {avatarBusy ? 'Загрузка…' : 'Загрузить картинку'}
                  </button>
                  {user.avatarUrl && (
                    <button type="button" className="ghost-btn" onClick={removeAvatar} disabled={avatarBusy}>
                      Убрать
                    </button>
                  )}
                </div>
              </div>

              <label className="settings-label">Отображаемое имя</label>
              <div className="settings-row">
                <input
                  className="set-input"
                  value={nick}
                  onChange={(e) => setNick(e.target.value)}
                  placeholder={user.username}
                  maxLength={32}
                />
                <button type="button" className="primary small" onClick={saveNick}>
                  Сохранить
                </button>
              </div>
              <div className="settings-hint">Логин для входа: {user.username}</div>

              <label className="settings-label">Статус</label>
              <div className="settings-row">
                <input
                  className="set-input"
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void saveStatus()
                  }}
                  placeholder="Чем занят?"
                  maxLength={80}
                />
                <button type="button" className="primary small" onClick={() => void saveStatus()}>
                  Сохранить
                </button>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {['🎮 Играю', '🎧 Слушаю музыку', '💻 Работаю', '😴 Отдыхаю'].map((p) => (
                  <button type="button" key={p} className="ghost-btn" onClick={() => setStatusDraft(p)}>
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setStatusDraft('')
                    void saveStatus('')
                  }}
                >
                  Очистить
                </button>
              </div>
              <div className="settings-hint">Виден другим, пока вы в сети</div>
            </div>
          )}

          {tab === 'voice' && (
            <div className="settings-panel">
              <label className="settings-label">Микрофон</label>
              <select className="settings-select" value={voice.micId} onChange={(e) => voice.setMicId(e.target.value)}>
                <option value="">По умолчанию</option>
                {mics.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Микрофон ' + d.deviceId.slice(0, 6)}
                  </option>
                ))}
              </select>

              <label className="settings-label">Динамик</label>
              <select className="settings-select" value={voice.spkId} onChange={(e) => voice.setSpkId(e.target.value)}>
                <option value="">По умолчанию</option>
                {spks.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Динамик ' + d.deviceId.slice(0, 6)}
                  </option>
                ))}
              </select>

              <label className="settings-label">Обработка микрофона</label>
              <div className="settings-toggles">
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Шумоподавление</span>
                    <span className="toggle-sub">Убирает фоновый шум: клавиатуру, вентилятор, гул</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={ap.noiseSuppression} onChange={() => toggleProc('noiseSuppression')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Эхоподавление</span>
                    <span className="toggle-sub">Убирает эхо от динамиков, попавшее в микрофон</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={ap.echoCancellation} onChange={() => toggleProc('echoCancellation')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Автоусиление громкости</span>
                    <span className="toggle-sub">Выравнивает громкость, если говоришь тихо или громко</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={ap.autoGainControl} onChange={() => toggleProc('autoGainControl')} />
                </label>
              </div>
              <div className="settings-hint">Применится при следующем включении микрофона</div>
            </div>
          )}

          {tab === 'notifications' && (
            <div className="settings-panel">
              <label className="settings-label">Push-уведомления</label>
              <div className="settings-toggles">
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Личные сообщения</span>
                    <span className="toggle-sub">Push, когда пишут в личку, а ты не в сети</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyDm ?? true} onChange={() => toggleNotifPref('notifyDm')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Упоминания</span>
                    <span className="toggle-sub">Push на @упоминания в сообществах</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyMention ?? true} onChange={() => toggleNotifPref('notifyMention')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Звонки</span>
                    <span className="toggle-sub">Push на входящий звонок</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.notifyCall ?? true} onChange={() => toggleNotifPref('notifyCall')} />
                </label>
                <label className="toggle-row">
                  <span className="toggle-text">
                    <span className="toggle-title">Не беспокоить</span>
                    <span className="toggle-sub">Отключает все push-уведомления, независимо от настроек выше</span>
                  </span>
                  <input type="checkbox" className="toggle-switch" checked={user.dndEnabled ?? false} onChange={() => toggleNotifPref('dndEnabled')} />
                </label>
              </div>
            </div>
          )}

          {tab === 'privacy' && (
            <div className="settings-panel">
              <label className="settings-label">Заблокированные пользователи</label>
              {blocked === null && <div className="settings-hint">Загрузка…</div>}
              {blocked !== null && blocked.length === 0 && (
                <div className="settings-hint">Вы никого не заблокировали</div>
              )}
              {blocked !== null && blocked.length > 0 && (
                <div className="admin-user-list">
                  {blocked.map((u) => (
                    <div className="admin-user-row" key={u.id}>
                      <Avatar name={u.displayName || u.username} url={u.avatarUrl} size={32} />
                      <div className="au-meta">
                        <div className="au-name">{u.displayName || u.username}</div>
                        <div className="au-stats">@{u.username}</div>
                      </div>
                      <button className="ghost-btn small" onClick={() => unblock(u.id)}>
                        Разблокировать
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <label className="settings-label">О приложении</label>
              <div className="settings-hint">
                {/* Абсолютный адрес: в Electron/Android относительный /privacy.html вёл бы в никуда */}
                <a
                  href={`${appOrigin()}/privacy.html`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--brand)', fontWeight: 600 }}
                >
                  Политика конфиденциальности
                </a>
              </div>
            </div>
          )}

          {tab === 'updates' && (
            <div className="settings-panel">
              <label className="settings-label">Версия TarnVeil для Android</label>
              <div className="settings-update-card">
                <div>
                  <strong>{androidUpdate.installedVersion ? `Установлена версия ${androidUpdate.installedVersion}` : 'Проверка версии приложения'}</strong>
                  <span>
                    {androidUpdate.supported
                      ? 'Можно вручную проверить обновление, даже если раньше вы отказались от установки.'
                      : 'Откройте этот раздел в приложении TarnVeil на Android.'}
                  </span>
                </div>
                <button
                  type="button"
                  className="primary small"
                  disabled={androidUpdate.checking || androidUpdate.installing || !androidUpdate.supported}
                  onClick={() => void checkAndroidUpdate()}
                >
                  {androidUpdate.checking ? 'Проверяем…' : 'Проверить обновления'}
                </button>
              </div>
              {androidUpdate.installing && androidUpdate.progress && (
                <div className="settings-update-progress">
                  <span>Загрузка обновления</span>
                  <b>{androidUpdate.progress.percent}%</b>
                </div>
              )}
              {updateMessage && <div className="settings-hint settings-update-message">{updateMessage}</div>}
            </div>
          )}

          {tab === 'account' && (
            <div className="settings-panel">
              <label className="settings-label">Смена пароля</label>
              <form className="set-pw-form" onSubmit={submitPw}>
                <input
                  type="password"
                  className="set-input"
                  placeholder="Текущий пароль"
                  value={pwCur}
                  onChange={(e) => setPwCur(e.target.value)}
                  autoComplete="current-password"
                />
                <input
                  type="password"
                  className="set-input"
                  placeholder="Новый пароль (мин. 6 символов)"
                  value={pwNew}
                  onChange={(e) => setPwNew(e.target.value)}
                  autoComplete="new-password"
                />
                <button type="submit" className="primary small">
                  Сохранить пароль
                </button>
                {pwMsg && <div className="add-friend-msg">{pwMsg}</div>}
              </form>

              <label className="settings-label">Сессия</label>
              <div className="settings-actions">
                {user.isAdmin && (
                  <button
                    type="button"
                    className="primary settings-action-btn"
                    onClick={() => {
                      onClose()
                      nav('/admin')
                    }}
                  >
                    <Icon name="shield" size={16} /> Админ-панель
                  </button>
                )}
                <button type="button" className="btn-danger settings-action-btn" onClick={onLogout}>
                  <Icon name="leave" size={16} /> Выйти из аккаунта
                </button>
              </div>

              <div className="settings-danger-zone">
                <button type="button" className="btn-danger settings-action-btn" onClick={() => setDelOpen((o) => !o)}>
                  <Icon name="trash" size={16} /> Удалить аккаунт
                </button>
                {delOpen && (
                  <form className="set-pw-form" onSubmit={doDeleteAccount}>
                    <div className="settings-hint">
                      Удаление аккаунта необратимо: пропадут ваши сообщения, личные диалоги, созданные
                      сообщества и все данные.
                    </div>
                    <input
                      type="password"
                      className="set-input"
                      placeholder="Подтвердите паролем"
                      value={delPw}
                      onChange={(e) => setDelPw(e.target.value)}
                      autoComplete="current-password"
                    />
                    <button type="submit" className="btn-danger small" disabled={delBusy}>
                      {delBusy ? 'Удаление…' : 'Удалить навсегда'}
                    </button>
                    {delMsg && <div className="add-friend-msg">{delMsg}</div>}
                  </form>
                )}
              </div>
            </div>
          )}

          {msg && <div className="add-friend-msg" style={{ marginTop: 10 }}>{msg}</div>}
        </div>
      </div>
      </Modal>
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

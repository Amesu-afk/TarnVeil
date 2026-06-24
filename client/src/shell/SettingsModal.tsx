import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import { api } from '../lib/api'
import { downscaleImage } from '../lib/image'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'

interface AdminUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  serverCount?: number
  messageCount?: number
}

interface ReportItem {
  id: string
  targetType: string
  targetId: string
  reason: string
  resolved: boolean
  createdAt: string
  reporter: { id: string; username: string; displayName?: string | null }
}

const REPORT_LABELS: Record<string, string> = {
  user: 'Пользователь',
  message: 'Сообщение',
  dm: 'Личное сообщение',
  discussion: 'Обсуждение',
  post: 'Пост в обсуждении'
}

// Полные настройки аккаунта (как в первоначальном варианте): аватар, имя, устройства
// звука, обработка микрофона, смена пароля, (для админа) пользователи, выход.
// Открывается из меню аккаунта (десктоп — TopNav, мобилка — шапка «Главной»).
export default function SettingsModal({ onClose }: { onClose: () => void }) {
  const { user, token, onUserUpdate, onLogout } = useAppCtx()
  const { statusOf, setStatus } = useAppData()
  const voice = useVoiceCtx()

  const [nick, setNick] = useState(user.displayName || '')
  const [statusDraft, setStatusDraft] = useState(() => statusOf(user.id) || '')
  const [msg, setMsg] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const avatarInput = useRef<HTMLInputElement>(null)

  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [spks, setSpks] = useState<MediaDeviceInfo[]>([])

  const [pwOpen, setPwOpen] = useState(false)
  const [pwCur, setPwCur] = useState('')
  const [pwNew, setPwNew] = useState('')
  const [pwMsg, setPwMsg] = useState('')

  const [adminUsers, setAdminUsers] = useState<AdminUser[] | null>(null)
  const [adminMsg, setAdminMsg] = useState('')

  const [blocked, setBlocked] = useState<AdminUser[] | null>(null)
  const [reports, setReports] = useState<ReportItem[] | null>(null)

  const [delOpen, setDelOpen] = useState(false)
  const [delPw, setDelPw] = useState('')
  const [delMsg, setDelMsg] = useState('')
  const [delBusy, setDelBusy] = useState(false)

  // Списки устройств: кратко берём микрофон, чтобы получить их названия (без доступа пусто)
  useEffect(() => {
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
  }, [])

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

  function saveStatus() {
    setStatus(statusDraft.trim())
    setMsg(statusDraft.trim() ? 'Статус обновлён ✓' : 'Статус очищен ✓')
  }

  async function pickAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setAvatarBusy(true)
    setMsg('')
    try {
      const prepared = await downscaleImage(file, 512, 0.85)
      const up = await api.uploadFile(prepared, token)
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

  async function submitPw(e: FormEvent) {
    e.preventDefault()
    if (pwNew.length < 6) {
      setPwMsg('Новый пароль — минимум 6 символов')
      return
    }
    setPwMsg('')
    try {
      await api.changePassword(pwCur, pwNew, token)
      setPwMsg('Пароль изменён ✓')
      setPwCur('')
      setPwNew('')
    } catch (e2) {
      setPwMsg(e2 instanceof Error ? e2.message : 'Не удалось сменить пароль')
    }
  }

  async function loadAdmin() {
    setAdminMsg('')
    try {
      const r = await api.adminListUsers(token)
      setAdminUsers(r.users)
    } catch (e) {
      setAdminMsg(e instanceof Error ? e.message : 'Не удалось загрузить пользователей')
    }
  }
  async function delUser(id: string, name: string) {
    if (!window.confirm(`Удалить пользователя «${name}» со всеми его данными? Это необратимо.`)) return
    try {
      await api.adminDeleteUser(id, token)
      setAdminUsers((prev) => prev?.filter((u) => u.id !== id) ?? null)
    } catch (e) {
      setAdminMsg(e instanceof Error ? e.message : 'Не удалось удалить пользователя')
    }
  }

  async function loadBlocks() {
    try {
      const r = await api.listBlocks(token)
      setBlocked(r.blocked)
    } catch {
      setBlocked([])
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
  async function loadReports() {
    setAdminMsg('')
    try {
      const r = await api.adminListReports(token)
      setReports(r.reports)
    } catch (e) {
      setAdminMsg(e instanceof Error ? e.message : 'Не удалось загрузить жалобы')
    }
  }
  async function resolveReport(id: string) {
    try {
      await api.adminResolveReport(id, token)
      setReports((prev) => prev?.filter((r) => r.id !== id) ?? null)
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

  return (
    <Modal title="Настройки" onClose={onClose} width={460}>
      <div className="settings-panel">
        <label className="settings-label">Аватар</label>
        <div className="settings-av-wrap">
          <Avatar name={user.displayName || user.username} url={user.avatarUrl} size={64} />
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
              if (e.key === 'Enter') saveStatus()
            }}
            placeholder="Чем занят?"
            maxLength={80}
          />
          <button type="button" className="primary small" onClick={saveStatus}>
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
              setStatus('')
              setMsg('Статус очищен ✓')
            }}
          >
            Очистить
          </button>
        </div>
        <div className="settings-hint">Виден другим, пока вы в сети</div>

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

        {msg && <div className="add-friend-msg">{msg}</div>}

        <div className="settings-actions">
          <button type="button" className="primary" onClick={() => setPwOpen((o) => !o)}>
            🔑 Сменить пароль
          </button>
          <button type="button" className="primary" onClick={() => (blocked ? setBlocked(null) : loadBlocks())}>
            🚫 Заблокированные
          </button>
          {user.isAdmin && (
            <button type="button" className="primary" onClick={() => (adminUsers ? setAdminUsers(null) : loadAdmin())}>
              👥 Пользователи
            </button>
          )}
          {user.isAdmin && (
            <button type="button" className="primary" onClick={() => (reports ? setReports(null) : loadReports())}>
              🚩 Жалобы
            </button>
          )}
          <button type="button" className="btn-danger" onClick={onLogout}>
            ⎋ Выйти из аккаунта
          </button>
        </div>

        {pwOpen && (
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
        )}

        {adminUsers && (
          <div className="admin-user-list">
            {adminMsg && <div className="add-friend-msg">{adminMsg}</div>}
            {adminUsers.length === 0 && <div className="settings-hint">Нет пользователей</div>}
            {adminUsers.map((u) => (
              <div className="admin-user-row" key={u.id}>
                <Avatar name={u.displayName || u.username} url={u.avatarUrl} size={32} />
                <div className="au-meta">
                  <div className="au-name">{u.displayName || u.username}</div>
                  <div className="au-stats">@{u.username}</div>
                </div>
                {u.id !== user.id && (
                  <button className="btn-danger small" onClick={() => delUser(u.id, u.displayName || u.username)}>
                    Удалить
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {blocked && (
          <div className="admin-user-list">
            {blocked.length === 0 && <div className="settings-hint">Вы никого не заблокировали</div>}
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

        {reports && (
          <div className="admin-user-list">
            {reports.length === 0 && <div className="settings-hint">Открытых жалоб нет</div>}
            {reports.map((r) => (
              <div className="admin-user-row" key={r.id}>
                <div className="au-meta">
                  <div className="au-name">
                    {REPORT_LABELS[r.targetType] || r.targetType}
                    {r.reason ? ` — ${r.reason}` : ''}
                  </div>
                  <div className="au-stats">
                    от @{r.reporter.username} · {r.targetType}:{r.targetId.slice(0, 8)}
                  </div>
                </div>
                <button className="ghost-btn small" onClick={() => resolveReport(r.id)}>
                  Закрыть
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="settings-danger-zone">
          <button type="button" className="btn-danger" onClick={() => setDelOpen((o) => !o)}>
            🗑 Удалить аккаунт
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

        <div className="settings-hint" style={{ marginTop: 14, textAlign: 'center' }}>
          <a href="/privacy.html" target="_blank" rel="noreferrer" style={{ color: 'var(--brand)', fontWeight: 600 }}>
            Политика конфиденциальности
          </a>
        </div>
      </div>
    </Modal>
  )
}

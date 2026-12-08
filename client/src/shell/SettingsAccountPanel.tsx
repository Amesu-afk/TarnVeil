import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/ui/Icon'
import GuestLogoutConfirm from '../components/GuestLogoutConfirm'
import { useAppCtx } from '../app/AppContext'
import { api, setMediaToken } from '../lib/net/api'
import { copyText } from '../lib/ui'
import { formatAgo } from '../lib/format'
import { markRecoveryCodeSaved, markRecoveryCodeShown } from '../lib/crypto/recoveryCodeSaved'
import {
  countRetiredOnServer,
  createRecoveryCode,
  inspectRewrapOutlook,
  prepareRewrapForNewPassword,
  recoverWithCode,
  recoveryCodeFileContents,
  retiredKeyCount,
  unlockRetiredKeys,
  type RewrapOutlook
} from '../lib/crypto/e2ee'

// Активный вход с одного устройства (GET /auth/sessions)
interface DeviceSession {
  id: string
  device: string
  ip: string | null
  createdAt: string
  lastSeenAt: string
  current: boolean
}

// Вкладка «Аккаунт»: закрепление гостя, код восстановления, смена пароля,
// устройства с активным входом и удаление аккаунта. Вынесена из SettingsModal
// целиком, включая загрузку сессий/ключей и подтверждение выхода гостя.
export default function SettingsAccountPanel({ onClose }: { onClose: () => void }) {
  const { user, token, onUserUpdate, onLogout, onTokenUpdate } = useAppCtx()
  const nav = useNavigate()

  const [pwCur, setPwCur] = useState('')
  const [pwNew, setPwNew] = useState('')
  const [pwMsg, setPwMsg] = useState('')

  // Код восстановления: заведён ли (null — ещё не спрашивали) и свежесозданный код,
  // который показываем ровно один раз — на сервере лежит только обёртка, повторно
  // показать его неоткуда.
  const [hasRecoveryCode, setHasRecoveryCode] = useState<boolean | null>(null)
  const [freshRecoveryCode, setFreshRecoveryCode] = useState('')
  const [recoveryBusy, setRecoveryBusy] = useState(false)
  const [recoveryMsg, setRecoveryMsg] = useState('')
  const [recoveryCopied, setRecoveryCopied] = useState(false)
  const [recoveryPasswordOpen, setRecoveryPasswordOpen] = useState(false)
  const [recoveryPassword, setRecoveryPassword] = useState('')

  // Отставные пары: сколько лежит на сервере и сколько удалось поднять в этой вкладке.
  // Поднятые ключи живут только в памяти — на диск их не кладём, это ключи от переписки,
  // к которой человек уже потерял обычный доступ.
  const [retiredCount, setRetiredCount] = useState(0)
  const [retiredOpened, setRetiredOpened] = useState(() => retiredKeyCount())
  const [retiredSecret, setRetiredSecret] = useState('')
  const [retiredBusy, setRetiredBusy] = useState(false)
  const [retiredMsg, setRetiredMsg] = useState('')

  // Состояние ключа ТЕКУЩЕЙ пары: подходит ли тот, что лежит на этом устройстве.
  // Нужно, чтобы предложить ввод кода ровно тем, у кого переписка не открывается.
  const [keyOutlook, setKeyOutlook] = useState<RewrapOutlook | null>(null)
  const [currentSecret, setCurrentSecret] = useState('')
  const [currentBusy, setCurrentBusy] = useState(false)
  const [currentMsg, setCurrentMsg] = useState('')

  // «Закрепить аккаунт» (только для гостя): свои логин и пароль вместо сгенерированных
  const [claimU, setClaimU] = useState('')
  const [claimPw, setClaimPw] = useState('')
  const [claimMsg, setClaimMsg] = useState('')
  const [claimBusy, setClaimBusy] = useState(false)
  // Сообщение об успешном закреплении: раньше показывал общий msg модалки.
  const [msg, setMsg] = useState('')
  const [guestLogoutOpen, setGuestLogoutOpen] = useState(false)

  // Активные входы (устройства). null — ещё не загружали.
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null)
  const [sessionsMsg, setSessionsMsg] = useState('')

  const [delOpen, setDelOpen] = useState(false)
  const [delPw, setDelPw] = useState('')
  const [delMsg, setDelMsg] = useState('')
  const [delBusy, setDelBusy] = useState(false)

  // Панель монтируется только на вкладке аккаунта — загрузки разовые при заходе.
  useEffect(() => {
    api
      .getSessions(token)
      .then((r) => setSessions(r.sessions))
      .catch(() => setSessions([]))
  }, [token])

  useEffect(() => {
    api
      .keysMe(token)
      .then((keys) => setHasRecoveryCode(!!keys.recoveryEncPrivKey))
      .catch(() => setHasRecoveryCode(false))
  }, [token])

  useEffect(() => {
    let cancelled = false
    void countRetiredOnServer()
      .then((n) => { if (!cancelled) setRetiredCount(n) })
      .catch(() => {})
    // Тем же заходом выясняем, открывается ли переписка ключом этого устройства.
    inspectRewrapOutlook()
      .then((outlook) => { if (!cancelled) setKeyOutlook(outlook) })
      .catch(() => { /* сеть молчит — блок ввода кода просто не покажем */ })
    return () => { cancelled = true }
  }, [])

  async function revokeSession(id: string) {
    setSessionsMsg('')
    try {
      await api.revokeSession(id, token)
      setSessions((prev) => (prev ? prev.filter((s) => s.id !== id) : prev))
      setSessionsMsg('Вход завершён ✓')
    } catch (e) {
      setSessionsMsg(e instanceof Error ? e.message : 'Не удалось завершить вход')
    }
  }

  async function revokeOtherSessions() {
    setSessionsMsg('')
    try {
      const r = await api.revokeOtherSessions(token)
      setSessions((prev) => (prev ? prev.filter((s) => s.current) : prev))
      setSessionsMsg(r.revoked > 0 ? `Завершено входов: ${r.revoked} ✓` : 'Других устройств не было')
    } catch (e) {
      setSessionsMsg(e instanceof Error ? e.message : 'Не удалось завершить другие входы')
    }
  }

  async function makeRecoveryCode(e: FormEvent) {
    e.preventDefault()
    if (recoveryBusy) return
    const password = recoveryPassword
    if (!password) {
      setRecoveryMsg('Введите текущий пароль')
      return
    }
    // Пароль нужен только этому запросу. Убираем его из React-состояния до
    // сетевого вызова и не возвращаем в поле после ошибки.
    setRecoveryPassword('')
    setRecoveryPasswordOpen(false)
    setRecoveryBusy(true)
    setRecoveryMsg('')
    setRecoveryCopied(false)
    try {
      const code = await createRecoveryCode(password)
      setFreshRecoveryCode(code)
      setHasRecoveryCode(true)
      // Выдан новый код — прежняя отметка о сохранении относилась к старому.
      markRecoveryCodeShown(user.id)
    } catch (e) {
      setRecoveryMsg(e instanceof Error ? e.message : 'Не удалось создать код восстановления')
    } finally {
      setRecoveryBusy(false)
    }
  }

  // Код открывает прежний ключ и делает его ключом этого устройства. Отдельно от
  // отставных пар: там речь о переписке ДО смены ключа, здесь — о текущей, которую
  // человек не видит вовсе.
  async function submitCurrentUnlock(e: FormEvent) {
    e.preventDefault()
    if (currentBusy) return
    setCurrentBusy(true)
    setCurrentMsg('')
    try {
      await recoverWithCode(currentSecret)
      setCurrentSecret('')
      setCurrentMsg('Ключ восстановлен — обновляем, сейчас переписка откроется.')
      // Уже загруженные диалоги расшифровываются один раз при построении списка,
      // поэтому сами не перечитаются — как и при подъёме отставных ключей.
      window.setTimeout(() => window.location.reload(), 1200)
    } catch (err) {
      setCurrentMsg(err instanceof Error ? err.message : 'Не удалось открыть переписку этим кодом')
    } finally {
      setCurrentBusy(false)
    }
  }

  async function submitRetiredUnlock(e: FormEvent) {
    e.preventDefault()
    if (retiredBusy) return
    setRetiredBusy(true)
    setRetiredMsg('')
    try {
      const opened = await unlockRetiredKeys(retiredSecret)
      if (opened === 0) {
        setRetiredMsg('Не подошло. Это должен быть пароль, который стоял до смены ключа, или прежний код.')
        return
      }
      setRetiredSecret('')
      setRetiredOpened(retiredKeyCount())
      setRetiredMsg(`Открыто прежних ключей: ${opened}. Обновляем — сейчас старая переписка откроется.`)
      // Уже загруженные сообщения расшифровываются один раз при построении списка,
      // поэтому сами по себе они не перечитаются. Ключи сохранены в защищённом
      // хранилище и переживут перезагрузку — она и есть самый надёжный способ
      // перечитать сразу все открытые диалоги.
      window.setTimeout(() => window.location.reload(), 1200)
    } catch (err) {
      setRetiredMsg(err instanceof Error ? err.message : 'Не удалось открыть прежний ключ')
    } finally {
      setRetiredBusy(false)
    }
  }

  function downloadRecoveryCode() {
    if (!freshRecoveryCode) return
    const blob = new Blob([recoveryCodeFileContents(freshRecoveryCode, user.username)], {
      type: 'text/plain;charset=utf-8'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tarnveil-recovery-${user.username}.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    // Отзываем не сразу: часть оболочек (Electron/WebView) читает поток уже после клика.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
    markRecoveryCodeSaved(user.id)
  }

  async function submitPw(e: FormEvent) {
    e.preventDefault()
    if (pwNew.length < 10) {
      setPwMsg('Новый пароль — минимум 10 символов')
      return
    }
    setPwMsg('')
    try {
      // Готовим новый зашифрованный backup до запроса, но записываем его сервером
      // в той же БД-операции, что и новый passwordHash. Иначе сбой между двумя
      // запросами мог навсегда оставить backup зашифрованным старым паролем.
      const rewrap = await prepareRewrapForNewPassword(pwNew)
      const res = await api.changePassword(
        pwCur,
        pwNew,
        token,
        rewrap.encPrivKey,
        rewrap.pubKey,
        rewrap.escrowEncPrivKey,
        // Обычная смена пароля ротацию пары не делает никогда — согласие не посылаем.
        false,
        rewrap.umkPassword
      )
      // Сервер увеличил sessionVersion (отзыв старых токенов на других устройствах) и
      // выдал новый — сохраняем его, иначе эта же сессия вылетит на следующем запросе.
      if (res?.token) onTokenUpdate(res.token)
      // Медиа-токен тоже привязан к sessionVersion — без свежего картинки /uploads/ дадут 401
      if (res?.mediaToken) setMediaToken(res.mediaToken)
      setPwMsg(res?.mediaRevocationPending
        ? 'Пароль изменён. TarnMedia временно не подтвердил завершение старых звонков — новые подключения уже заблокированы.'
        : 'Пароль изменён ✓')
      setPwCur('')
      setPwNew('')
    } catch (e2) {
      setPwMsg(e2 instanceof Error ? e2.message : 'Не удалось сменить пароль')
    }
  }

  // Гость закрепляет аккаунт: задаёт свои логин и пароль, isGuest снимается. Дальше это
  // обычный аккаунт — можно входить с других устройств. Порядок как у смены пароля:
  // сначала свежие токены (sessionVersion вырос), потом перешифровка ключа E2EE.
  async function submitClaim(e: FormEvent) {
    e.preventDefault()
    if (claimBusy) return
    if (claimPw.length < 10) {
      setClaimMsg('Пароль — минимум 10 символов')
      return
    }
    setClaimMsg('')
    setClaimBusy(true)
    try {
      const rewrap = await prepareRewrapForNewPassword(claimPw)
      // pubKey едет вместе с encPrivKey: если пара родилась здесь (у гостя ключей ещё не
      // было), сервер обязан записать ОБЕ половины. Иначе в него шифровали бы старым
      // открытым ключом, к которому приватной части уже ни у кого нет.
      const res = await api.claimAccount(claimU.trim(), claimPw, token, rewrap.encPrivKey, rewrap.pubKey, rewrap.escrowEncPrivKey)
      if (res?.token) onTokenUpdate(res.token)
      if (res?.mediaToken) setMediaToken(res.mediaToken)
      // isGuest в ответе уже false — форма закрепления сменится обычной сменой пароля
      onUserUpdate(res.user)
      setClaimU('')
      setClaimPw('')
      setMsg(res?.mediaRevocationPending
        ? 'Аккаунт закреплён. TarnMedia временно не подтвердил завершение старых звонков.'
        : 'Аккаунт закреплён ✓ Теперь можно входить с любого устройства.')
    } catch (e2) {
      setClaimMsg(e2 instanceof Error ? e2.message : 'Не удалось закрепить аккаунт')
    } finally {
      setClaimBusy(false)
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
    <>
      <div className="settings-panel">
        {msg && <div className="add-friend-msg">{msg}</div>}
        {user.isGuest ? (
          <>
            <label className="settings-label">Закрепить аккаунт</label>
            <div className="settings-hint">
              Аккаунт гостевой: он живёт только на этом устройстве, и войти в него на другом
              (или после чистки браузера) нельзя. Задай свои логин и пароль — аккаунт со всей
              перепиской останется за тобой.
            </div>
            <form className="set-pw-form" onSubmit={submitClaim}>
              <input
                className="set-input"
                placeholder="Логин (для входа)"
                value={claimU}
                onChange={(e) => setClaimU(e.target.value)}
                autoComplete="username"
              />
              <input
                type="password"
                className="set-input"
                placeholder="Пароль (мин. 10 символов)"
                value={claimPw}
                onChange={(e) => setClaimPw(e.target.value)}
                autoComplete="new-password"
              />
              <button type="submit" className="primary small" disabled={claimBusy}>
                {claimBusy ? 'Сохраняем…' : 'Закрепить аккаунт'}
              </button>
              {claimMsg && <div className="add-friend-msg">{claimMsg}</div>}
            </form>
          </>
        ) : (
          <>
            <label className="settings-label">Код восстановления аккаунта</label>
            <div className="settings-hint">
              Открывает доступ и вашу личную переписку, если пароль забыт и вы заходите с нового
              устройства. Показывается один раз — сохраните его вне приложения. Сервер код
              не видит и подобрать не может.
            </div>
            {freshRecoveryCode ? (
              <div className="set-recovery-code">
                <code>{freshRecoveryCode}</code>
                {/* Файл первым и основной кнопкой: скопированный в буфер код теряется
                    при следующем копировании, а файл доживает до нужного момента. */}
                <button type="button" className="primary small" onClick={downloadRecoveryCode}>
                  Скачать файлом
                </button>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={async () => {
                    const copied = await copyText(freshRecoveryCode)
                    setRecoveryCopied(copied)
                    if (copied) markRecoveryCodeSaved(user.id)
                  }}
                >
                  {recoveryCopied ? 'Скопировано ✓' : 'Копировать'}
                </button>
                <button type="button" className="ghost-btn" onClick={() => setFreshRecoveryCode('')}>
                  Я сохранил
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="ghost-btn"
                  onClick={() => {
                    setRecoveryPasswordOpen(true)
                    setRecoveryMsg('')
                  }}
                  disabled={recoveryBusy}
                >
                  {hasRecoveryCode
                    ? 'Создать новый код аккаунта (прежний перестанет работать)'
                    : 'Создать код восстановления аккаунта'}
                </button>
                {recoveryPasswordOpen && (
                  <form className="set-pw-form" onSubmit={makeRecoveryCode}>
                    <input
                      type="password"
                      className="set-input"
                      aria-label="Текущий пароль"
                      placeholder="Текущий пароль"
                      value={recoveryPassword}
                      onChange={(e) => setRecoveryPassword(e.target.value)}
                      autoComplete="current-password"
                      autoFocus
                    />
                    <button type="submit" className="primary small" disabled={recoveryBusy || !recoveryPassword}>
                      {recoveryBusy ? 'Создаём…' : 'Подтвердить и создать'}
                    </button>
                  </form>
                )}
              </>
            )}
            {recoveryMsg && <div className="add-friend-msg">{recoveryMsg}</div>}

            {/* Ввод кода для ТЕКУЩЕЙ пары. До этого единственным местом ввода был
                экран обязательной смены пароля, поэтому код, выданный
                администратором без сброса, человеку было просто некуда деть.
                Показываем, только когда ключа на устройстве действительно нет:
                всем остальным это лишний повод для тревоги. */}
            {keyOutlook && keyOutlook.hasHistory && !keyOutlook.keepsHistory && (
              <>
                <label className="settings-label">Доступ к личной переписке</label>
                <div className="settings-hint">
                  На этом устройстве нет ключа от вашей переписки — старые сообщения не
                  открываются. Введите код восстановления: свой или тот, что выдал
                  администратор. Пароль при этом менять не нужно.
                </div>
                <form className="set-pw-form" onSubmit={submitCurrentUnlock}>
                  <input
                    type="password"
                    className="set-input"
                    placeholder="Код восстановления"
                    value={currentSecret}
                    onChange={(e) => setCurrentSecret(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button type="submit" className="ghost-btn" disabled={currentBusy || !currentSecret.trim()}>
                    {currentBusy ? 'Открываем…' : 'Открыть переписку'}
                  </button>
                </form>
                {currentMsg && <div className="add-friend-msg">{currentMsg}</div>}
              </>
            )}

            {/* Блок появляется, только если на сервере есть отставные пары: у
                большинства их нет никогда, и место занимать незачем. */}
            {retiredCount > 0 && (
              <>
                <label className="settings-label">Переписка под прежним ключом</label>
                <div className="settings-hint">
                  {retiredOpened > 0
                    ? 'Прежний ключ поднят — старые сообщения читаются. До перезагрузки приложения.'
                    : `У вас ${retiredCount === 1 ? 'есть переписка' : 'есть переписки'}, зашифрованная ключом, который сменился. Введите пароль, который был у вас тогда, или прежний код восстановления — старые сообщения откроются.`}
                </div>
                {retiredOpened === 0 && (
                  <form className="set-pw-form" onSubmit={submitRetiredUnlock}>
                    <input
                      type="password"
                      className="set-input"
                      placeholder="Прежний пароль или код восстановления"
                      value={retiredSecret}
                      onChange={(e) => setRetiredSecret(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button type="submit" className="ghost-btn" disabled={retiredBusy || !retiredSecret.trim()}>
                      {retiredBusy ? 'Открываем…' : 'Открыть старую переписку'}
                    </button>
                  </form>
                )}
                {retiredMsg && <div className="add-friend-msg">{retiredMsg}</div>}
              </>
            )}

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
                placeholder="Новый пароль (мин. 10 символов)"
                value={pwNew}
                onChange={(e) => setPwNew(e.target.value)}
                autoComplete="new-password"
              />
              <button type="submit" className="primary small">
                Сохранить пароль
              </button>
              {pwMsg && <div className="add-friend-msg">{pwMsg}</div>}
            </form>
          </>
        )}

        <label className="settings-label">Устройства с активным входом</label>
        <div className="settings-hint">
          Здесь видно, откуда выполнен вход в аккаунт. Если какое-то устройство вам
          незнакомо — завершите его вход и смените пароль.
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="ghost-btn settings-action-btn"
            onClick={() => {
              onClose()
              void nav('/qr')
            }}
          >
            Подключить устройство по QR-коду
          </button>
        </div>
        {sessions === null && <div className="settings-hint">Загрузка…</div>}
        {sessions !== null && sessions.length === 0 && (
          <div className="settings-hint">Активных входов не найдено</div>
        )}
        {sessions !== null && sessions.length > 0 && (
          <div className="admin-user-list">
            {sessions.map((s) => (
              <div className="admin-user-row" key={s.id}>
                <Icon name={s.current ? 'shield' : 'leave'} size={20} />
                <div className="au-meta">
                  <div className="au-name">
                    {s.device}
                    {s.current && <span className="settings-badge">это устройство</span>}
                  </div>
                  <div className="au-stats">
                    {s.ip ? `${s.ip} · ` : ''}
                    был активен {formatAgo(s.lastSeenAt)}
                  </div>
                </div>
                {!s.current && (
                  <button className="ghost-btn small" onClick={() => void revokeSession(s.id)}>
                    Завершить
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {sessions !== null && sessions.some((s) => !s.current) && (
          <div className="settings-actions">
            <button
              type="button"
              className="ghost-btn settings-action-btn"
              onClick={() => void revokeOtherSessions()}
            >
              <Icon name="leave" size={16} /> Выйти на других устройствах
            </button>
          </div>
        )}
        {sessionsMsg && <div className="add-friend-msg">{sessionsMsg}</div>}

        <label className="settings-label">Сессия</label>
        <div className="settings-actions">
          {user.isAdmin && (
            <button
              type="button"
              className="primary settings-action-btn"
              onClick={() => {
                onClose()
                void nav('/admin')
              }}
            >
              <Icon name="shield" size={16} /> Админ-панель
            </button>
          )}
          <button
            type="button"
            className="btn-danger settings-action-btn"
            onClick={() => (user.isGuest ? setGuestLogoutOpen(true) : onLogout())}
          >
            <Icon name="leave" size={16} /> Выйти из аккаунта
          </button>
        </div>

        {/* Гостю удаление недоступно: подтверждение требует пароль, которого гость не знает.
            Терять нечего и так — выход без закрепления навсегда закрывает аккаунт. */}
        {!user.isGuest && (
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
        )}
      </div>
      {guestLogoutOpen && <GuestLogoutConfirm onConfirm={onLogout} onClose={() => setGuestLogoutOpen(false)} />}
    </>
  )
}

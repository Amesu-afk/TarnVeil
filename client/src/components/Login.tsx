import { useState, type FormEvent } from 'react'
import { api, fileUrl, setMediaToken, appOrigin, IS_ELECTRON } from '../lib/api'
import logoUrl from '../assets/logo-ghost.svg'
import { bootstrapWithPassword } from '../lib/e2ee'
import { Capacitor } from '@capacitor/core'

interface User {
  id: string
  username: string
  displayName?: string | null
  isAdmin?: boolean
}

interface Props {
  onAuth: (token: string, user: User) => void
}

export default function Login({ onAuth }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const data =
        mode === 'login'
          ? await api.login(username, password)
          : await api.register(username, password, displayName)
      // Подготовить ключи E2EE лички ДО входа в приложение (пароль доступен только тут):
      // создаём пару при регистрации / расшифровываем приватный ключ при входе. Не критично —
      // если не выйдет, личка просто будет работать без сквозного шифрования.
      await bootstrapWithPassword(data.token, data.user.id, password)
      // Медиа-токен для картинок /uploads/ — ДО onAuth, чтобы первый рендер
      // приложения сразу строил адреса с подписью (иначе 401 до следующего /auth/me)
      setMediaToken(data.mediaToken)
      onAuth(data.token, data.user)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Что-то пошло не так')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="center">
      <form className="auth-card" onSubmit={submit}>
        {Capacitor.isNativePlatform() && (
          <img className="auth-logo" src={logoUrl} alt="TarnVeil" width={108} height={108} />
        )}
        <h1 className="logo">TarnVeil</h1>
        <p className="subtitle">{mode === 'login' ? 'С возвращением!' : 'Создай аккаунт'}</p>

        <label>{mode === 'register' ? 'Логин (для входа)' : 'Имя пользователя'}</label>
        <input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="например, alex"
          autoComplete="username"
          autoFocus
        />

        {mode === 'register' && (
          <>
            <label>Ник для отображения (необязательно)</label>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="как тебя видят в чатах"
              autoComplete="nickname"
            />
          </>
        )}

        <label>Пароль</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="минимум 6 символов"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />

        {error && <div className="error">{error}</div>}

        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Подождите…' : mode === 'login' ? 'Войти' : 'Зарегистрироваться'}
        </button>

        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login')
            setError('')
          }}
        >
          {mode === 'login' ? 'Нет аккаунта? Создать' : 'Уже есть аккаунт? Войти'}
        </button>

        {/* Внутри десктопного приложения кнопка «для Windows» не нужна — оно уже установлено */}
        {!Capacitor.isNativePlatform() && !IS_ELECTRON && (
          <a className="download-app windows" href={fileUrl('/download/tarnveil-setup.exe')} download>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M3 5.5 10.5 4.4v7.1H3V5.5Zm0 13 7.5 1.1v-7H3v5.9ZM11.5 4.25 21 3v8.5h-9.5v-7.25Zm0 15.5L21 21v-8.5h-9.5v7.25Z" />
            </svg>
            Скачать приложение для Windows
          </a>
        )}
        {!Capacitor.isNativePlatform() && (
          <a className="download-app" href={fileUrl('/download/tarnveil.apk')} download>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1Z" />
              <path d="M5 19a1 1 0 0 1 1-1h12a1 1 0 1 1 0 2H6a1 1 0 0 1-1-1Z" />
            </svg>
            Скачать приложение для Android
          </a>
        )}

        {/* Абсолютный адрес: в Electron/Android страница открыта не с прод-домена,
            и относительный /privacy.html вёл бы в никуда */}
        <a
          className="login-privacy"
          href={`${appOrigin()}/privacy.html`}
          target="_blank"
          rel="noreferrer"
        >
          Политика конфиденциальности
        </a>
      </form>
    </div>
  )
}

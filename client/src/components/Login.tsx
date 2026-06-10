import { useState, type FormEvent } from 'react'
import { api } from '../lib/api'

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
        <h1 className="logo">RuDiscord</h1>
        <p className="subtitle">{mode === 'login' ? 'С возвращением!' : 'Создай аккаунт'}</p>

        <label>{mode === 'register' ? 'Логин (для входа)' : 'Имя пользователя'}</label>
        <input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="например, alex"
          autoFocus
        />

        {mode === 'register' && (
          <>
            <label>Ник для отображения (необязательно)</label>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="как тебя видят в чатах"
            />
          </>
        )}

        <label>Пароль</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="минимум 6 символов"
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
      </form>
    </div>
  )
}

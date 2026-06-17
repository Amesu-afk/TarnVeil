import { useEffect, useState } from 'react'
import { api, ApiError } from './lib/api'
import Login from './components/Login'
import AppRoutes from './app/AppRoutes'

interface User {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  isAdmin?: boolean
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('token'))
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [offline, setOffline] = useState(false) // сервер недоступен/тормозит — сессию НЕ рвём

  // При старте/смене токена проверяем его на сервере.
  // ВАЖНО: на экран входа уходим ТОЛЬКО при честном 401 (токен невалиден).
  // Если сервер недоступен или перегружен — держим сессию и повторяем попытки,
  // показывая «переподключение», а не страницу входа.
  useEffect(() => {
    if (!token) {
      setLoading(false)
      return
    }
    let cancelled = false
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    async function check() {
      try {
        const data = await api.me(token!)
        if (cancelled) return
        setUser(data.user)
        setOffline(false)
        setLoading(false)
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && err.status === 401) {
          // токен действительно протух/невалиден — забываем его
          localStorage.removeItem('token')
          setToken(null)
          setLoading(false)
          return
        }
        // сеть/5xx/таймаут — сервер недоступен; не разлогиниваем, пробуем снова
        attempt++
        setOffline(true)
        setLoading(false)
        timer = setTimeout(check, Math.min(2000 * attempt, 10000))
      }
    }

    check()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [token])

  function handleAuth(newToken: string, newUser: User) {
    localStorage.setItem('token', newToken)
    setToken(newToken)
    setUser(newUser)
    setOffline(false)
  }

  function handleLogout() {
    localStorage.removeItem('token')
    setToken(null)
    setUser(null)
  }

  if (loading) return <div className="center">Загрузка…</div>
  // Токен есть, но сервер не отвечает — «переподключение», а НЕ страница входа
  if (token && !user && offline)
    return (
      <div className="center">
        <div className="reconnect">
          <div className="reconnect-spinner" />
          <div className="reconnect-title">Связь с сервером потеряна</div>
          <div className="reconnect-sub">Пробуем переподключиться…</div>
          <button className="link" onClick={handleLogout}>
            Выйти
          </button>
        </div>
      </div>
    )
  if (!token || !user) return <Login onAuth={handleAuth} />
  return <AppRoutes token={token} user={user} onLogout={handleLogout} onUserUpdate={setUser} />
}

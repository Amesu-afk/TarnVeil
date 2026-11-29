import { useEffect, useState } from 'react'
import { api, ApiError, setAuthFailureHandler, setMediaToken } from './lib/net/api'
import { initPush, stopPush } from './lib/net/push'
import { cleanupWebPush, detachWebPush } from './lib/net/webPush'
import Login from './components/Login'
import ForcedPasswordChange from './components/ForcedPasswordChange'
import AppRoutes from './app/AppRoutes'
import LanguageSwitcher from './i18n/LanguageSwitcher'
import { startMetrika, stopMetrika } from './lib/metrics'

interface User {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  bio?: string | null
  createdAt?: string
  isAdmin?: boolean
  isGuest?: boolean
  mustChangePassword?: boolean
  notifyDm?: boolean
  notifyMention?: boolean
  notifyCall?: boolean
  notifyEvent?: boolean
  dndEnabled?: boolean
}

function isQrLoginLocation(): boolean {
  const route = window.location.hash.replace(/^#/, '')
  return route === '/qr' || route.startsWith('/qr?') || route.startsWith('/qr/')
}

export default function App() {
  const [qrLoginRoute, setQrLoginRoute] = useState(isQrLoginLocation)
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('token'))
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [offline, setOffline] = useState(false) // сервер недоступен/тормозит — сессию НЕ рвём
  const [banned, setBanned] = useState<string | null>(null) // текст причины/срока бана — от сервера

  // Глобальная реакция на 401/403(banned) с ЛЮБОГО запроса, не только загрузочного /auth/me —
  // если пользователя забанили прямо во время сессии, следующий же запрос должен вырубить его.
  useEffect(() => {
    setAuthFailureHandler((failure) => {
      if (failure.kind === 'banned') setBanned(failure.message)
      if (failure.kind === 'password_change_required') {
        setUser((current) => current ? { ...current, mustChangePassword: true } : current)
        return
      }
      localStorage.removeItem('token')
      setToken(null)
      setUser(null)
    })
    return () => setAuthFailureHandler(null)
  }, [])

  // Метрика живёт только на публичных экранах (вход, лендинг). Токен из localStorage
  // читается синхронно при инициализации состояния, поэтому у вернувшегося пользователя
  // счётчик не поднимется ни на кадр. Момент самого входа закрывает handleAuth.
  useEffect(() => {
    const onHashChange = () => setQrLoginRoute(isQrLoginLocation())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])
  useEffect(() => {
    if (token || qrLoginRoute) stopMetrika()
    else startMetrika()
  }, [token, qrLoginRoute])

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
        // Медиа-токен ставим ДО setUser: первый рендер приложения уже строит
        // адреса картинок /uploads/ через fileUrl, без токена они дали бы 401
        setMediaToken(data.mediaToken)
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
        if (err instanceof ApiError && err.status === 403 && err.data?.code === 'banned') {
          // authFailureHandler уже очистил токен и показал экран блокировки — не ретраим
          setLoading(false)
          return
        }
        // сеть/5xx/таймаут — сервер недоступен; не разлогиниваем, пробуем снова
        attempt++
        setOffline(true)
        setLoading(false)
        timer = setTimeout(() => void check(), Math.min(2000 * attempt, 10000))
      }
    }

    void check()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [token])

  // Медиа-токен живёт 12–24 часа — обновляем в фоне, чтобы долгоживущая вкладка
  // не осталась с протухшими адресами картинок. Плюс при возврате вкладки из фона
  // (ноутбук спал дольше интервала — таймеры в это время не тикают).
  useEffect(() => {
    if (!token || !user) return
    let lastRefresh = Date.now()
    const refresh = async () => {
      try {
        const data = await api.mediaToken(token)
        setMediaToken(data.mediaToken)
        lastRefresh = Date.now()
      } catch {
        /* сеть/сервер — попробуем в следующий раз, старый токен ещё жив */
      }
    }
    const interval = setInterval(() => void refresh(), 4 * 60 * 60 * 1000)
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRefresh > 60 * 60 * 1000) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [token, user])

  // Register the native Android installation with FCM only after the session
  // has been validated. On web and Electron initPush is a no-op.
  useEffect(() => {
    if (!token || !user) return
    void initPush(token)
    // Уведомления браузера выключены (см. lib/webPush): снимаем подписки, оставшиеся
    // с тех пор, когда они были включены, — иначе сервер слал бы их и дальше.
    void cleanupWebPush(token)
  }, [token, user])

  function handleAuth(newToken: string, newUser: User) {
    // Синхронно, ДО setToken: пассивные эффекты React отрабатывают уже после отрисовки,
    // так что через эффект Вебвизор успел бы снять первый кадр приложения — а это главная
    // с превью личной переписки.
    stopMetrika()
    localStorage.setItem('token', newToken)
    setToken(newToken)
    setUser(newUser)
    setOffline(false)
    setBanned(null)
  }

  function handleLogout() {
    if (token) {
      void stopPush(token)
      void detachWebPush(token)
      void api.logout(token).catch(() => {})
    }
    localStorage.removeItem('token')
    setToken(null)
    setUser(null)
    setMediaToken(null)
  }

  // Смена пароля на сервере отзывает старые токены (sessionVersion++) и присылает новый —
  // без этого пользователь тут же вылетел бы из своей же текущей сессии.
  function handleTokenUpdate(newToken: string) {
    localStorage.setItem('token', newToken)
    setToken(newToken)
  }

  if (loading) {
    return (
      <>
        <LanguageSwitcher className="language-switcher--auth" />
        <div className="center">Загрузка…</div>
      </>
    )
  }
  // Забанен — показываем причину/срок вместо страницы входа, пока не нажмут «Выйти»
  if (banned)
    return (
      <>
        <LanguageSwitcher className="language-switcher--auth" />
        <div className="center">
          <div className="reconnect">
            <div className="banned-icon">!</div>
            <div className="reconnect-title">Аккаунт заблокирован</div>
            <div className="reconnect-sub">{banned}</div>
            <button className="link" onClick={() => setBanned(null)}>
              Выйти
            </button>
          </div>
        </div>
      </>
    )
  // Токен есть, но сервер не отвечает — «переподключение», а НЕ страница входа
  if (token && !user && offline)
    return (
      <>
        <LanguageSwitcher className="language-switcher--auth" />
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
      </>
    )
  if (!token || !user) return <Login onAuth={handleAuth} />
  if (user.mustChangePassword) {
    return (
      <>
        <LanguageSwitcher className="language-switcher--auth" />
        <ForcedPasswordChange
          token={token}
          user={user}
          onLogout={handleLogout}
          onUserUpdate={setUser}
          onTokenUpdate={handleTokenUpdate}
        />
      </>
    )
  }
  return (
    <AppRoutes
      token={token}
      user={user}
      onLogout={handleLogout}
      onUserUpdate={setUser}
      onTokenUpdate={handleTokenUpdate}
    />
  )
}

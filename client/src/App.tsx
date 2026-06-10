import { useEffect, useState } from 'react'
import { api } from './lib/api'
import Login from './components/Login'
import Chat from './components/Chat'

interface User {
  id: string
  username: string
  displayName?: string | null
  isAdmin?: boolean
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('token'))
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  // При старте: если есть сохранённый токен — проверяем его на сервере
  useEffect(() => {
    if (!token) {
      setLoading(false)
      return
    }
    api
      .me(token)
      .then((data) => setUser(data.user))
      .catch(() => {
        // токен протух/невалиден — забываем его
        localStorage.removeItem('token')
        setToken(null)
      })
      .finally(() => setLoading(false))
  }, [])

  function handleAuth(newToken: string, newUser: User) {
    localStorage.setItem('token', newToken)
    setToken(newToken)
    setUser(newUser)
  }

  function handleLogout() {
    localStorage.removeItem('token')
    setToken(null)
    setUser(null)
  }

  if (loading) return <div className="center">Загрузка…</div>
  if (!token || !user) return <Login onAuth={handleAuth} />
  return <Chat token={token} user={user} onLogout={handleLogout} onUserUpdate={setUser} />
}

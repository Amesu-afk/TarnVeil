import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../lib/net/api'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'

// Вступление по ссылке-приглашению (/#/join/:code) — открывается кликом по ссылке или
// сканом QR из InviteModal. HashRouter подхватывает #/join/CODE из адресной строки даже
// после логина/регистрации (App.tsx не трогает location.hash, пока пользователь не вошёл).
export default function JoinPage() {
  const { code = '' } = useParams()
  const nav = useNavigate()
  const { token } = useAppCtx()
  const { reloadServers } = useAppData()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .joinByCode(code, token)
      .then(async (r) => {
        await reloadServers()
        if (!cancelled) void nav(`/communities/${r.server.id}`, { replace: true })
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Не удалось вступить')
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, token])

  if (error) {
    return (
      <div className="center">
        <div className="reconnect">
          <div className="reconnect-title">{error}</div>
          <button className="link" onClick={() => nav('/')}>
            На главную
          </button>
        </div>
      </div>
    )
  }

  return <div className="center">Вступаем в сообщество…</div>
}

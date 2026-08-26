import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../ui/Avatar'
import { Icon } from '../ui/Icon'
import { api } from '../../lib/net/api'
import { useAppCtx } from '../../app/AppContext'
import { useAppData } from '../../app/AppData'
import { plural } from '../../lib/format'
import './inviteCard.css'

// Карточка приглашения в сообщество прямо в переписке — вместо голой ссылки.
//
// Куда зовут, видно ДО согласия: название, описание, сколько там людей. Вступление
// происходит здесь же, без ухода на страницу /join, — иначе выходило, что человек
// сперва вступает, а потом смотрит, куда попал.

interface InvitePreview {
  code: string
  state: 'ok' | 'expired' | 'exhausted'
  alreadyMember: boolean
  server: { id: string; name: string; description: string | null; avatarUrl: string | null; members: number }
}

const DEAD: Record<string, string> = {
  expired: 'Срок приглашения истёк',
  exhausted: 'Приглашение больше недоступно',
  missing: 'Приглашение не найдено',
}

export default function InviteCard({ code }: { code: string }) {
  const { token } = useAppCtx()
  const { reloadServers } = useAppData()
  const nav = useNavigate()
  const [preview, setPreview] = useState<InvitePreview | null>(null)
  const [dead, setDead] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setDead(null)
    api
      .invitePreview(code, token)
      .then((p: InvitePreview) => {
        if (cancelled) return
        if (p.state === 'ok') setPreview(p)
        else {
          setPreview(p)
          setDead(DEAD[p.state] ?? DEAD.missing)
        }
      })
      .catch(() => {
        if (!cancelled) setDead(DEAD.missing)
      })
    return () => {
      cancelled = true
    }
  }, [code, token])

  async function join() {
    if (!preview) return
    setJoining(true)
    setFailed(null)
    try {
      const r = await api.joinByCode(code, token)
      await reloadServers()
      void nav(`/communities/${r.server.id}`)
    } catch (error) {
      setFailed(error instanceof Error ? error.message : 'Не удалось вступить')
      setJoining(false)
    }
  }

  // Пока не ответил сервер — заглушка тех же размеров: карточка не должна дёргать ленту.
  if (!preview) {
    return (
      <div className="invite-card loading">
        <div className="invite-card-head">
          <span className="invite-card-skeleton-avatar" />
          <span className="invite-card-skeleton-lines" />
        </div>
      </div>
    )
  }

  const { server } = preview

  return (
    <div className="invite-card">
      <div className="invite-card-label">
        <Icon name="communities" size={13} /> Приглашение в сообщество
      </div>
      <div className="invite-card-head">
        <Avatar name={server.name} url={server.avatarUrl} size={48} />
        <div className="invite-card-info">
          <div className="invite-card-name">{server.name}</div>
          <div className="invite-card-meta">
            {server.members} {plural(server.members, 'участник', 'участника', 'участников')}
          </div>
        </div>
      </div>
      {server.description?.trim() && <div className="invite-card-desc">{server.description.trim()}</div>}

      {dead ? (
        <div className="invite-card-dead">{dead}</div>
      ) : preview.alreadyMember ? (
        <button type="button" className="invite-card-btn ghost" onClick={() => nav(`/communities/${server.id}`)}>
          Вы уже участник — открыть
        </button>
      ) : (
        <button type="button" className="invite-card-btn" onClick={() => void join()} disabled={joining}>
          {joining ? 'Вступаем…' : 'Присоединиться'}
        </button>
      )}
      {failed && <div className="invite-card-dead">{failed}</div>}
    </div>
  )
}

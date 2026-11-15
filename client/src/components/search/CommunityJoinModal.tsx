import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, api, type GlobalServerHit } from '../../lib/net/api'
import { useAppCtx } from '../../app/AppContext'
import { useAppData } from '../../app/AppData'
import { plural } from '../../lib/format'
import Avatar from '../ui/Avatar'
import Modal from '../ui/Modal'

// Карточка сообщества, найденного в ГЛОБАЛЬНОМ поиске. В поиске только открытые
// сообщества (isDiscoverable), поэтому код приглашения не нужен — вступаем в один клик.
// Если к моменту нажатия владелец закрыл сообщество, сервер вернёт 403 и мы покажем
// его текст: вход станет возможен только по коду.
export default function CommunityJoinModal({ community, onClose }: { community: GlobalServerHit; onClose: () => void }) {
  const nav = useNavigate()
  const { token } = useAppCtx()
  const { reloadServers } = useAppData()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function join() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.joinOpenServer(community.id, token)
      // Список сообществ должен обновиться ДО перехода: /communities/:id для не-участника
      // показывает заглушку «Сообщество не найдено», пока servers не придут с сервера.
      await reloadServers()
      onClose()
      void nav(`/communities/${r.server.id}`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось вступить')
      setBusy(false)
    }
  }

  return (
    <Modal title="Сообщество" onClose={onClose} className="community-join-modal">
      <div className="community-join-card">
        <Avatar name={community.name} url={community.avatarUrl} size={72} />
        <div className="community-join-name">{community.name}</div>
        <div className="community-join-meta">
          {community.memberCount > 0
            ? `${community.memberCount} ${plural(community.memberCount, 'участник', 'участника', 'участников')}`
            : 'Пока без участников'}
        </div>
        {community.description && <p className="community-join-desc">{community.description}</p>}
        {error ? (
          <div className="community-join-error" role="alert">
            {error}
          </div>
        ) : null}
        <button type="button" className="fr-btn-primary" disabled={busy} onClick={() => void join()}>
          {busy ? 'Вступаем…' : 'Вступить'}
        </button>
        <button type="button" className="link" onClick={onClose}>
          Позже
        </button>
      </div>
    </Modal>
  )
}

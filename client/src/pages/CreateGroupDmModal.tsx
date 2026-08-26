import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../components/ui/Modal'
import { ProfileAvatar } from '../components/ui/UserProfile'
import { Icon } from '../components/ui/Icon'
import { api } from '../lib/net/api'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'

export default function CreateGroupDmModal({ onClose }: { onClose: () => void }) {
  const { token } = useAppCtx()
  const { friends, online, nameOf, reloadGroupDms } = useAppData()
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const normalized = query.trim().toLocaleLowerCase('ru-RU')
  const shown = friends.filter((friend) => !normalized || nameOf(friend).toLocaleLowerCase('ru-RU').includes(normalized))

  function toggle(userId: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(userId)) next.delete(userId)
      else if (next.size < 9) next.add(userId)
      return next
    })
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (busy || name.trim().length < 2 || selected.size < 2) return
    setBusy(true)
    setError('')
    try {
      const result = await api.createGroupDm(name.trim(), Array.from(selected), token)
      void reloadGroupDms()
      onClose()
      void nav(`/messages/group/${result.group.id}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось создать группу')
      setBusy(false)
    }
  }

  return (
    <Modal title="Новый групповой чат" onClose={onClose}>
      <form className="gdm-create" onSubmit={create}>
        <label className="gdm-create-label">
          Название
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Например, Поход на выходных"
            maxLength={50}
          />
        </label>

        <div className="gdm-create-search">
          <Icon name="search" size={17} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Найти друга" />
          <span>{selected.size}/9</span>
        </div>

        <div className="gdm-create-list">
          {shown.length === 0 ? (
            <div className="cf-empty">{friends.length ? 'Никого не найдено' : 'Сначала добавьте друзей'}</div>
          ) : (
            shown.map((friend) => (
              <div className="gdm-create-friend" key={friend.id}>
                <input
                  id={`new-group-member-${friend.id}`}
                  type="checkbox"
                  checked={selected.has(friend.id)}
                  disabled={!selected.has(friend.id) && selected.size >= 9}
                  onChange={() => toggle(friend.id)}
                />
                <ProfileAvatar user={friend} size={38} online={online.has(friend.id)} />
                <label htmlFor={`new-group-member-${friend.id}`}>{nameOf(friend)}</label>
              </div>
            ))
          )}
        </div>

        {error && <div className="gdm-create-error">{error}</div>}
        <div className="gdm-create-actions">
          <span>Выберите минимум двух друзей</span>
          <button type="submit" disabled={busy || name.trim().length < 2 || selected.size < 2}>
            {busy ? 'Создаём…' : 'Создать чат'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

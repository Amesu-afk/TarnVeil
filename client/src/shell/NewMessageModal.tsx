import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Modal from '../components/ui/Modal'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { useAppData, type PersonUser } from '../app/AppData'

// «Новое сообщение» — поиск среди недавних собеседников и друзей, клик открывает личку.
// Открывается из меню «Создать» (десктоп и мобилка), поэтому живёт в shell и опирается
// на глобальные стили (.cf-* в shell.css), а не на messages.css конкретной страницы.
export default function NewMessageModal({ onClose }: { onClose: () => void }) {
  const nav = useNavigate()
  const { conversations, friends, online, nameOf } = useAppData()
  const [q, setQ] = useState('')

  // Недавние собеседники в начале, затем остальные друзья — без повторов.
  const people: PersonUser[] = []
  const seen = new Set<string>()
  for (const c of conversations) {
    if (!seen.has(c.user.id)) {
      seen.add(c.user.id)
      people.push(c.user)
    }
  }
  for (const f of friends) {
    if (!seen.has(f.id)) {
      seen.add(f.id)
      people.push(f)
    }
  }

  const norm = q.trim().toLocaleLowerCase('ru-RU')
  const shown = norm ? people.filter((u) => nameOf(u).toLocaleLowerCase('ru-RU').includes(norm)) : people

  function openDm(id: string) {
    onClose()
    void nav(`/messages/${id}`)
  }

  return (
    <Modal title="Новое сообщение" onClose={onClose}>
      <div className="cf-search">
        <Icon name="search" size={18} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по имени или логину" />
      </div>
      <div className="cf-list-label">{norm ? 'Результаты' : 'Недавние'}</div>
      <div className="cf-list">
        {shown.length === 0 ? (
          <div className="cf-empty">{friends.length === 0 ? 'Сначала добавьте друзей' : 'Никого не нашлось'}</div>
        ) : (
          shown.map((u) => (
            <button key={u.id} className="cf-person" onClick={() => openDm(u.id)}>
              <Avatar name={nameOf(u)} url={u.avatarUrl} size={38} />
              <span className="cf-person-name">{nameOf(u)}</span>
              <span className={online.has(u.id) ? 'cf-status on' : 'cf-status'} />
            </button>
          ))
        )}
      </div>
    </Modal>
  )
}

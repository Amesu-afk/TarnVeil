import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { useAppData } from '../app/AppData'
import { cx } from '../lib/ui'

export type MessagesTab = 'all' | 'unread' | 'direct' | 'groups' | 'requests'

const FILTERS: { key: MessagesTab; label: string; icon: string }[] = [
  { key: 'all', label: 'Все', icon: 'chat' },
  { key: 'unread', label: 'Непрочитанные', icon: 'dot' },
  { key: 'direct', label: 'Личные', icon: 'friends' },
  { key: 'groups', label: 'Групповые', icon: 'group' },
  { key: 'requests', label: 'Запросы', icon: 'user-plus' },
]

export function isMessagesTab(value: unknown): value is MessagesTab {
  return FILTERS.some((f) => f.key === value)
}

export default function MessagesSidebar({
  activeTab = 'all',
  onTabChange,
}: {
  activeTab?: MessagesTab
  onTabChange?: (tab: MessagesTab) => void
}) {
  const nav = useNavigate()
  const { conversations, unreadDms, friends, incoming, online, nameOf } = useAppData()
  const [newOpen, setNewOpen] = useState(false)
  const [newQ, setNewQ] = useState('')

  const unreadCount = conversations.filter((c) => unreadDms[c.user.id]).length
  const counts: Record<MessagesTab, number> = {
    all: conversations.length,
    unread: unreadCount,
    direct: conversations.length,
    groups: 0,
    requests: incoming.length,
  }
  const newFriends = friends.filter((f) => !newQ.trim() || nameOf(f).toLowerCase().includes(newQ.trim().toLowerCase()))

  function pickTab(tab: MessagesTab) {
    if (onTabChange) onTabChange(tab)
    else nav('/messages', { state: { tab } })
  }

  return (
    <>
      <div className="ms-side">
        <div className="ms-side-top">
          <div className="ms-side-title">Сообщения</div>
          <button className="ms-icon-btn" title="Новое сообщение" onClick={() => setNewOpen(true)}>
            <Icon name="edit" size={18} />
          </button>
        </div>
        <button className="ms-new-btn" onClick={() => setNewOpen(true)}>
          <Icon name="edit" size={18} /> Новое сообщение
        </button>
        <nav className="ms-filters">
          {FILTERS.map((f) => (
            <button key={f.key} className={cx('ms-filter', activeTab === f.key && 'active')} onClick={() => pickTab(f.key)}>
              {f.key === 'unread' ? <span className="ms-dot" /> : <Icon name={f.icon} size={18} />}
              <span className="ms-filter-label">{f.label}</span>
              <span className="ms-filter-count">{counts[f.key]}</span>
            </button>
          ))}
        </nav>
        <div className="ms-side-note">
          <Icon name="lock" size={18} />
          <span>Ваши сообщения защищены — их видят только участники диалога.</span>
        </div>
      </div>

      {newOpen && (
        <Modal title="Новое сообщение" onClose={() => setNewOpen(false)}>
          <div className="ms-new-search">
            <Icon name="search" size={18} />
            <input autoFocus value={newQ} onChange={(e) => setNewQ(e.target.value)} placeholder="Найти друга" />
          </div>
          <div className="ms-new-list">
            {newFriends.length === 0 ? (
              <div className="ms-new-empty">{friends.length === 0 ? 'Сначала добавьте друзей' : 'Никого не нашлось'}</div>
            ) : (
              newFriends.map((f) => (
                <button
                  key={f.id}
                  className="ms-new-item"
                  onClick={() => {
                    setNewOpen(false)
                    nav(`/messages/${f.id}`)
                  }}
                >
                  <Avatar name={nameOf(f)} url={f.avatarUrl} size={36} online={online.has(f.id)} />
                  <span>{nameOf(f)}</span>
                </button>
              ))
            )}
          </div>
        </Modal>
      )}
    </>
  )
}

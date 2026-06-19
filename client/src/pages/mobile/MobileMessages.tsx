import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import { cx } from '../../lib/ui'
import { formatTime } from '../../lib/format'
import { useAppData, type Conversation } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import './mobile-ui.css'
import './messages.mobile.css'

type Tab = 'all' | 'unread' | 'direct' | 'groups' | 'requests'
const FILTERS: { key: Tab; label: string }[] = [
  { key: 'all', label: 'Все' },
  { key: 'unread', label: 'Непрочитанные' },
  { key: 'direct', label: 'Личные' },
  { key: 'groups', label: 'Групповые' },
  { key: 'requests', label: 'Запросы' },
]

function convoTime(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const y = new Date()
  y.setDate(y.getDate() - 1)
  if (d.toDateString() === now.toDateString()) return formatTime(iso)
  if (d.toDateString() === y.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
}

// Мобильный экран «Сообщения» (список диалогов). Данные общие с десктопом.
export default function MobileMessages() {
  const nav = useNavigate()
  const { conversations, unreadDms, online, nameOf, friends, incoming, favorites, toggleFavorite } = useAppData()
  const voice = useVoiceCtx()

  const [tab, setTab] = useState<Tab>('all')
  const [searchOpen, setSearchOpen] = useState(false)
  const [q, setQ] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [newQ, setNewQ] = useState('')

  const query = q.trim().toLowerCase()
  const unreadCount = conversations.filter((c) => unreadDms[c.user.id]).length
  const counts: Record<Tab, number> = {
    all: conversations.length,
    unread: unreadCount,
    direct: conversations.length,
    groups: 0,
    requests: incoming.length,
  }

  const pinned = conversations.filter((c) => favorites.has(c.user.id))
  let shown = conversations.filter((c) => !query || nameOf(c.user).toLowerCase().includes(query))
  if (tab === 'unread') shown = shown.filter((c) => unreadDms[c.user.id])

  const newFriends = friends.filter(
    (f) => !newQ.trim() || nameOf(f).toLowerCase().includes(newQ.trim().toLowerCase())
  )
  const isFriend = (id: string) => friends.some((f) => f.id === id)

  function row(c: Conversation, pin: boolean) {
    const id = c.user.id
    const unread = unreadDms[id]
    const on = online.has(id)
    return (
      <div className="mm-convo" key={(pin ? 'p' : '') + id}>
        <button className="mm-convo-main" onClick={() => nav(`/messages/${id}`)}>
          <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={46} online={on} />
          <div className="mm-convo-info">
            <div className="mm-convo-top">
              <span className="mm-convo-name">{nameOf(c.user)}</span>
              <span className="mm-convo-time">{convoTime(c.lastAt)}</span>
            </div>
            <div className="mm-convo-bottom">
              <span className="mm-convo-last">{c.lastContent || '—'}</span>
              {unread ? <span className="m-badge">{unread}</span> : null}
            </div>
          </div>
        </button>
        {pin ? (
          <button className="mm-pin" aria-label="Открепить" onClick={() => toggleFavorite(id)}>
            <Icon name="pin" size={18} />
          </button>
        ) : isFriend(id) ? (
          <button className="mm-call" aria-label="Позвонить" onClick={() => voice.startCall(c.user)}>
            <Icon name="phone" size={18} />
          </button>
        ) : null}
      </div>
    )
  }

  const headerActions = (
    <>
      <button
        className={cx('m-iconbtn', searchOpen && 'active')}
        aria-label="Поиск"
        onClick={() => {
          setSearchOpen((o) => !o)
          setQ('')
        }}
      >
        <Icon name="search" size={20} />
      </button>
      <button className="m-iconbtn" aria-label="Новое сообщение" onClick={() => setNewOpen(true)}>
        <Icon name="edit" size={20} />
      </button>
    </>
  )

  return (
    <div className="m-screen">
      <MobileHeader title="Сообщения" subtitle="Личные и групповые диалоги" actions={headerActions} />

      {searchOpen && (
        <div className="mm-search">
          <Icon name="search" size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти диалог" />
        </div>
      )}

      <div className="m-chips">
        {FILTERS.map((f) => (
          <button key={f.key} className={cx('m-chip', tab === f.key && 'active')} onClick={() => setTab(f.key)}>
            {f.label}
            {counts[f.key] > 0 && <span className="m-chip-count">{counts[f.key]}</span>}
          </button>
        ))}
      </div>

      {tab === 'groups' ? (
        <div className="m-empty">Групповые диалоги — скоро 🛠</div>
      ) : tab === 'requests' ? (
        <div className="m-empty">
          Заявки в друзья — во вкладке «Друзья»
          <button className="mm-empty-link" onClick={() => nav('/friends')}>
            Открыть «Друзья»
          </button>
        </div>
      ) : (
        <>
          {pinned.length > 0 && tab === 'all' && !query && (
            <>
              <div className="m-sec-head">
                <h2 className="mm-h2-ic">
                  <Icon name="pin" size={16} /> Закреплённые
                </h2>
              </div>
              <div className="m-card">{pinned.map((c) => row(c, true))}</div>
            </>
          )}

          <div className="m-sec-head">
            <h2>Недавние диалоги</h2>
          </div>
          {shown.length ? (
            <div className="m-card">{shown.map((c) => row(c, false))}</div>
          ) : (
            <div className="m-empty">{query ? 'Ничего не найдено' : 'Здесь появятся ваши диалоги'}</div>
          )}

          <div className="mm-secure">
            <Icon name="lock" size={16} />
            <span>Ваши личные сообщения защищены. Никто, кроме участников диалога, не может их прочитать.</span>
          </div>
        </>
      )}

      {newOpen && (
        <Modal title="Новое сообщение" onClose={() => setNewOpen(false)}>
          <div className="mm-new-search">
            <Icon name="search" size={18} />
            <input autoFocus value={newQ} onChange={(e) => setNewQ(e.target.value)} placeholder="Найти друга" />
          </div>
          <div className="mm-new-list">
            {newFriends.length === 0 ? (
              <div className="m-empty">{friends.length === 0 ? 'Сначала добавьте друзей' : 'Никого не нашлось'}</div>
            ) : (
              newFriends.map((f) => (
                <button
                  key={f.id}
                  className="mm-new-item"
                  onClick={() => {
                    setNewOpen(false)
                    nav(`/messages/${f.id}`)
                  }}
                >
                  <Avatar name={nameOf(f)} url={f.avatarUrl} size={40} online={online.has(f.id)} />
                  <span>{nameOf(f)}</span>
                </button>
              ))
            )}
          </div>
        </Modal>
      )}
    </div>
  )
}

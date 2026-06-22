import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { formatTime } from '../lib/format'
import { useAppData, type Conversation } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../lib/useIsMobile'
import MobileMessages from './mobile/MobileMessages'
import './messages.css'

type Tab = 'all' | 'unread' | 'direct' | 'groups' | 'requests'

const FILTERS: { key: Tab; label: string; icon: string }[] = [
  { key: 'all', label: 'Все', icon: 'chat' },
  { key: 'unread', label: 'Непрочитанные', icon: 'dot' },
  { key: 'direct', label: 'Личные', icon: 'friends' },
  { key: 'groups', label: 'Групповые', icon: 'group' },
  { key: 'requests', label: 'Запросы', icon: 'user-plus' },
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

function dialogsWord(n: number): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return 'диалог'
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return 'диалога'
  return 'диалогов'
}

function DesktopMessages() {
  const data = useAppData()
  const nav = useNavigate()
  const voice = useVoiceCtx()
  const { conversations, unreadDms, online, nameOf, friends, incoming } = data

  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [newQ, setNewQ] = useState('')
  // «Убрать из списка» — локально (история на сервере не удаляется): прячем диалог,
  // пока в нём не появится новое сообщение (lastAt станет позже момента скрытия).
  // Храним {userId: когда скрыт} в localStorage — переживает перезагрузку.
  const [hidden, setHidden] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('hiddenConvos') || '{}')
    } catch {
      return {}
    }
  })
  function hideConvo(id: string) {
    setHidden((prev) => {
      const next = { ...prev, [id]: new Date().toISOString() }
      localStorage.setItem('hiddenConvos', JSON.stringify(next))
      return next
    })
  }

  const query = q.trim().toLowerCase()
  const isHidden = (c: Conversation) => {
    const h = hidden[c.user.id]
    return !!h && new Date(c.lastAt).getTime() <= new Date(h).getTime()
  }
  const unreadCount = conversations.filter((c) => unreadDms[c.user.id]).length

  let shown = conversations.filter((c) => !isHidden(c) && (!query || nameOf(c.user).toLowerCase().includes(query)))
  if (tab === 'unread') shown = shown.filter((c) => unreadDms[c.user.id])

  const counts: Record<Tab, number> = {
    all: conversations.length,
    unread: unreadCount,
    direct: conversations.length,
    groups: 0,
    requests: incoming.length,
  }

  const newFriends = friends.filter((f) => !newQ.trim() || nameOf(f).toLowerCase().includes(newQ.trim().toLowerCase()))

  function renderConvo(c: Conversation) {
    const id = c.user.id
    const unread = unreadDms[id]
    const on = online.has(id)
    return (
      <div className={cx('ms-convo', !!unread && 'unread')} key={id}>
        <button className="ms-convo-main" onClick={() => nav(`/messages/${id}`)}>
          <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={48} online={on} />
          <div className="ms-convo-info">
            <div className="ms-convo-top">
              <span className="ms-convo-name">{nameOf(c.user)}</span>
              {unread ? <span className="ms-new-badge">новое</span> : null}
              <span className="ms-convo-time">{convoTime(c.lastAt)}</span>
            </div>
            <div className="ms-convo-bottom">
              <span className="ms-convo-last">{c.lastContent || '—'}</span>
              {unread ? <span className="ms-unread">{unread > 99 ? '99+' : unread}</span> : null}
            </div>
          </div>
        </button>
        <div className="ms-convo-actions">
          <button className="ms-act write" onClick={() => nav(`/messages/${id}`)}>
            <Icon name="chat" size={16} />
            <span>Написать</span>
          </button>
          <button className="ms-act call" title={`Позвонить ${nameOf(c.user)}`} onClick={() => voice.startCall(c.user)}>
            <Icon name="phone" size={16} />
          </button>
          <button className="ms-act danger" title="Убрать из списка" onClick={() => hideConvo(id)}>
            <Icon name="trash" size={16} />
          </button>
        </div>
      </div>
    )
  }

  const sidebar = (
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
          <button key={f.key} className={cx('ms-filter', tab === f.key && 'active')} onClick={() => setTab(f.key)}>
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
  )

  const right = (
    <div>
      <div className="ms-rp-title">Сводка сообщений</div>
      <div className="ms-rp-card">
        <div className="ms-rp-stat">
          <span className="ms-rp-ic">
            <Icon name="chat" />
          </span>
          <div>
            <b>{unreadCount}</b>
            <span>Непрочитанных диалогов</span>
          </div>
        </div>
      </div>
      <div className="ms-rp-card">
        <div className="ms-rp-stat">
          <span className="ms-rp-ic">
            <Icon name="communities" />
          </span>
          <div>
            <b>{conversations.length}</b>
            <span>Активных диалогов</span>
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <PageShell sidebar={sidebar} right={right}>
        <div className="ms-head">
          <h1>Личные и групповые диалоги</h1>
        </div>
        <div className="ms-search">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти диалог" />
        </div>

        {tab === 'groups' ? (
          <div className="ms-empty">Групповые диалоги — скоро 🛠</div>
        ) : tab === 'requests' ? (
          <div className="ms-empty">Заявки в друзья находятся во вкладке «Друзья»</div>
        ) : (
          <>
            <div className="ms-section">Недавние диалоги</div>
            <div className="ms-convos">
              {shown.length ? (
                shown.map(renderConvo)
              ) : (
                <div className="ms-empty">{query ? 'Ничего не найдено' : 'Здесь появятся ваши диалоги'}</div>
              )}
            </div>
            {shown.length > 0 && (
              <div className="ms-convo-foot">
                {shown.length} {dialogsWord(shown.length)}
              </div>
            )}
          </>
        )}
      </PageShell>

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

// На узких экранах — отдельный мобильный список, иначе десктопный.
export default function MessagesPage() {
  const isMobile = useIsMobile()
  return isMobile ? <MobileMessages /> : <DesktopMessages />
}

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import { cx } from '../../lib/ui'
import { formatTime, renderPreview } from '../../lib/format'
import { attachmentPreview } from '../../lib/messagePreview'
import { useAppData, type Conversation, type GroupDm } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import './mobile-ui.css'
import './messages.mobile.css'
import CreateGroupDmModal from '../CreateGroupDmModal'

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
  const { conversations, unreadDms, groupDms, unreadGroupDms, online, nameOf, friends, incoming, favorites, toggleFavorite } = useAppData()
  const voice = useVoiceCtx()

  const [tab, setTab] = useState<Tab>('all')
  const [searchOpen, setSearchOpen] = useState(false)
  const [q, setQ] = useState('')
  const [newOpen, setNewOpen] = useState(false)
  const [groupOpen, setGroupOpen] = useState(false)
  const [newQ, setNewQ] = useState('')

  const query = q.trim().toLowerCase()
  const unreadCount = conversations.filter((c) => unreadDms[c.user.id]).length + Object.keys(unreadGroupDms).length
  const counts: Record<Tab, number> = {
    all: conversations.length + groupDms.length,
    unread: unreadCount,
    direct: conversations.length,
    groups: groupDms.length,
    requests: incoming.length,
  }

  const pinned = conversations.filter((c) => favorites.has(c.user.id))
  let shown = conversations.filter((c) => !query || nameOf(c.user).toLowerCase().includes(query))
  if (tab === 'unread') shown = shown.filter((c) => unreadDms[c.user.id])
  let shownGroups = groupDms.filter((group) => !query || group.name.toLocaleLowerCase('ru-RU').includes(query))
  if (tab === 'unread') shownGroups = shownGroups.filter((group) => unreadGroupDms[group.id])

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
              <span className="mm-convo-last">
                {c.lastContent ? renderPreview(c.lastContent, c.user.id) : attachmentPreview({ attachmentUrl: c.lastAttachmentUrl, attachmentName: c.lastAttachmentName, attachmentType: c.lastAttachmentType }) || '—'}
              </span>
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

  function groupRow(group: GroupDm) {
    const unread = unreadGroupDms[group.id]
    const last = group.lastMessage
    return (
      <div className="mm-convo" key={group.id}>
        <button className="mm-convo-main" onClick={() => nav(`/messages/group/${group.id}`)}>
          <Avatar name={group.name} size={46} />
          <div className="mm-convo-info">
            <div className="mm-convo-top">
              <span className="mm-convo-name">{group.name}</span>
              <span className="mm-convo-time">{convoTime(group.updatedAt)}</span>
            </div>
            <div className="mm-convo-bottom">
              <span className="mm-convo-last">
                {last ? (
                  <>
                    {nameOf(last.sender)}: {last.content ? renderPreview(last.content, last.id) : attachmentPreview(last) || '—'}
                  </>
                ) : (
                  `${group.members.length} участников`
                )}
              </span>
              {unread ? <span className="m-badge">{unread}</span> : null}
            </div>
          </div>
        </button>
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

      {tab === 'requests' ? (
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

          {tab !== 'groups' && (
            <>
              <div className="m-sec-head"><h2>Личные диалоги</h2></div>
              {shown.length ? <div className="m-card">{shown.map((c) => row(c, false))}</div> : <div className="m-empty">Личных диалогов пока нет</div>}
            </>
          )}

          {tab !== 'direct' && (
            <>
              <div className="m-sec-head"><h2>Групповые чаты</h2></div>
              {shownGroups.length ? (
                <div className="m-card">{shownGroups.map(groupRow)}</div>
              ) : query ? (
                <div className="m-empty">Группы не найдены</div>
              ) : (
                <button type="button" className="m-empty m-empty-action" onClick={() => setGroupOpen(true)}>
                  <Icon name="user-plus" size={16} /> Создайте первый групповой чат
                </button>
              )}
            </>
          )}

          <div className="mm-secure">
            <Icon name="lock" size={16} />
            <span>Ваши личные сообщения защищены. Никто, кроме участников диалога, не может их прочитать.</span>
          </div>
        </>
      )}

      {newOpen && (
        <Modal title="Новое сообщение" onClose={() => setNewOpen(false)}>
          <button
            type="button"
            className="ms-new-group"
            onClick={() => {
              setNewOpen(false)
              setGroupOpen(true)
            }}
          >
            <Icon name="group" size={20} />
            <span><b>Новый групповой чат</b><small>Выберите от двух друзей</small></span>
            <Icon name="chevron" size={16} />
          </button>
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
      {groupOpen && <CreateGroupDmModal onClose={() => setGroupOpen(false)} />}
    </div>
  )
}

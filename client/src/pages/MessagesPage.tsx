import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { useUserProfile } from '../components/ui/UserProfile'
import { cx } from '../lib/ui'
import { formatTime, renderPreview, convoTime } from '../lib/format'
import { attachmentPreview } from '../lib/messagePreview'
import { useAppData, type Conversation, type GroupDm } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../lib/useIsMobile'
import MobileMessages from './mobile/MobileMessages'
import MessagesSidebar, { isMessagesTab, type MessagesTab } from './MessagesSidebar'
import CreateGroupDmModal from './CreateGroupDmModal'
import './messages.css'

type Tab = MessagesTab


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
  const location = useLocation()
  const voice = useVoiceCtx()
  const { openUserProfile } = useUserProfile()
  const { conversations, unreadDms, groupDms, unreadGroupDms, online, nameOf, favorites, toggleFavorite } = data

  const [tab, setTab] = useState<Tab>(() => {
    const state = location.state as { tab?: unknown } | null
    return isMessagesTab(state?.tab) ? state.tab : 'all'
  })
  const [q, setQ] = useState('')
  const [groupOpen, setGroupOpen] = useState(false) // создание группы из пустого состояния списка
  const [moreFor, setMoreFor] = useState<string | null>(null)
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
  const unreadCount = conversations.filter((c) => unreadDms[c.user.id]).length + Object.keys(unreadGroupDms).length

  let shown = conversations.filter((c) => !isHidden(c) && (!query || nameOf(c.user).toLowerCase().includes(query)))
  if (tab === 'unread') shown = shown.filter((c) => unreadDms[c.user.id])
  let shownGroups = groupDms.filter((group) => !query || group.name.toLocaleLowerCase('ru-RU').includes(query))
  if (tab === 'unread') shownGroups = shownGroups.filter((group) => unreadGroupDms[group.id])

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
              {favorites.has(id) && <Icon name="star" size={13} className="ms-convo-star" />}
              {unread ? <span className="ms-new-badge">новое</span> : null}
              <span className="ms-convo-time">{convoTime(c.lastAt)}</span>
            </div>
            <div className="ms-convo-bottom">
              <span className="ms-convo-last">
                {c.lastContent ? renderPreview(c.lastContent, id) : attachmentPreview({ attachmentUrl: c.lastAttachmentUrl, attachmentName: c.lastAttachmentName, attachmentType: c.lastAttachmentType }) || '—'}
              </span>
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
          <div className="ms-more-wrap">
            <button
              type="button"
              className={cx('ms-act', 'more', moreFor === id && 'active')}
              title="Ещё"
              aria-label={`Ещё действия с ${nameOf(c.user)}`}
              aria-haspopup="menu"
              aria-expanded={moreFor === id}
              onClick={() => setMoreFor((current) => (current === id ? null : id))}
            >
              <Icon name="dots" size={16} />
            </button>
            {moreFor === id && (
              <>
                <div className="ms-header-menu-backdrop" onClick={() => setMoreFor(null)} />
                <div className="ms-header-menu ms-convo-menu" role="menu" aria-label={`Действия с ${nameOf(c.user)}`}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      openUserProfile(c.user)
                      setMoreFor(null)
                    }}
                  >
                    <Icon name="friends" size={16} /> Открыть профиль
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      toggleFavorite(id)
                      setMoreFor(null)
                    }}
                  >
                    <Icon name="star" size={16} className={favorites.has(id) ? 'ms-menu-star-pinned' : undefined} /> {favorites.has(id) ? 'Открепить' : 'Закрепить'}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ms-header-menu-danger"
                    onClick={() => {
                      hideConvo(id)
                      setMoreFor(null)
                    }}
                  >
                    <Icon name="trash" size={16} /> Удалить диалог
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  function renderGroup(group: GroupDm) {
    const unread = unreadGroupDms[group.id]
    const last = group.lastMessage
    return (
      <div className={cx('ms-convo', !!unread && 'unread')} key={group.id}>
        <button className="ms-convo-main" onClick={() => nav(`/messages/group/${group.id}`)}>
          <Avatar name={group.name} size={48} />
          <div className="ms-convo-info">
            <div className="ms-convo-top">
              <span className="ms-convo-name">{group.name}</span>
              <span className="ms-group-size"><Icon name="group" size={12} /> {group.members.length}</span>
              {unread ? <span className="ms-new-badge">новое</span> : null}
              <span className="ms-convo-time">{convoTime(group.updatedAt)}</span>
            </div>
            <div className="ms-convo-bottom">
              <span className="ms-convo-last">
                {/* renderPreview: гифка/стикер в группе — подпись «GIF»/«Стикер», а не голая ссылка */}
                {last ? (
                  <>
                    {nameOf(last.sender)}: {last.content ? renderPreview(last.content, last.id) : attachmentPreview(last) || '—'}
                  </>
                ) : (
                  'Группа создана'
                )}
              </span>
              {unread ? <span className="ms-unread">{unread > 99 ? '99+' : unread}</span> : null}
            </div>
          </div>
        </button>
        <div className="ms-convo-actions">
          <button className="ms-act write" onClick={() => nav(`/messages/group/${group.id}`)}>
            <Icon name="chat" size={16} /> <span>Открыть</span>
          </button>
        </div>
      </div>
    )
  }

  const sidebar = <MessagesSidebar activeTab={tab} onTabChange={setTab} />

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
            <b>{conversations.length + groupDms.length}</b>
            <span>Активных диалогов</span>
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <PageShell sidebar={sidebar} right={right} className="ms-list-shell">
        <div className="ms-head">
          <h1>Личные и групповые диалоги</h1>
        </div>
        <div className="ms-search">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти диалог" />
        </div>

        {tab === 'requests' ? (
          <div className="ms-empty">Заявки в друзья находятся во вкладке «Друзья»</div>
        ) : (
          <>
            {tab !== 'groups' && (
              <>
                <div className="ms-section">Личные диалоги</div>
                <div className="ms-convos">{shown.length ? shown.map(renderConvo) : <div className="ms-empty">Личных диалогов пока нет</div>}</div>
              </>
            )}
            {tab !== 'direct' && (
              <>
                <div className="ms-section ms-section-groups">Групповые чаты</div>
                <div className="ms-convos">
                  {shownGroups.length ? (
                    shownGroups.map(renderGroup)
                  ) : query ? (
                    <div className="ms-empty">Группы не найдены</div>
                  ) : (
                    <button type="button" className="ms-empty ms-empty-action" onClick={() => setGroupOpen(true)}>
                      <Icon name="user-plus" size={16} /> Создайте первый групповой чат
                    </button>
                  )}
                </div>
              </>
            )}
            {shown.length + shownGroups.length > 0 && (
              <div className="ms-convo-foot">
                {shown.length + shownGroups.length} {dialogsWord(shown.length + shownGroups.length)}
              </div>
            )}
          </>
        )}
      </PageShell>

      {groupOpen && <CreateGroupDmModal onClose={() => setGroupOpen(false)} />}
    </>
  )
}

// На узких экранах — отдельный мобильный список, иначе десктопный.
export default function MessagesPage() {
  const isMobile = useIsMobile()
  return isMobile ? <MobileMessages /> : <DesktopMessages />
}

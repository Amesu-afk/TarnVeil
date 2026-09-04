import { lazy, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import MyProfileModal from '../shell/MyProfileModal'
import SettingsModal from '../shell/SettingsModal'
import CreateCommunityModal from '../shell/CreateCommunityModal'
import CreateGroupDmModal from './CreateGroupDmModal'
import AddFriendModal from '../shell/AddFriendModal'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { api } from '../lib/net/api'
import { formatEventWhen, formatTime, plural, convoTime } from '../lib/format'
import ConversationPreview from '../components/chat/ConversationPreview'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Conversation, type PersonUser } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../hooks/useIsMobile'
import { useIsNewcomer } from '../hooks/useWelcome'
import MobileHome from './mobile/MobileHome'
import './home.css'

// Экраны первого входа догружаются отдельно: их видит только новичок, а «Главная»
// лежит в стартовом бандле у всех (Suspense — в AppShell вокруг маршрутов).
const WelcomeHome = lazy(() => import('./WelcomeHome'))
const MobileWelcome = lazy(() => import('./mobile/MobileWelcome'))

interface UpcomingEvent {
  id: string
  serverId: string
  serverName: string
  channelId: string | null
  title: string
  startAt: string
  durationMin: number
  going: number
  myRsvp: 'going' | 'declined' | null
  live: boolean
}

interface RecentDiscussion {
  id: string
  serverId: string
  serverName: string
  serverAvatarUrl?: string | null
  title: string
  preview: string
  tags: string[]
  author?: PersonUser | null
  posts: number
  updatedAt: string
  pinned: boolean
}

function communityActivity(iso?: string): string {
  if (!iso) return 'Пока нет постов'
  const d = new Date(iso)
  const now = new Date()
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  const time = formatTime(iso)
  if (d.toDateString() === now.toDateString()) return `Сегодня, ${time}`
  if (d.toDateString() === yesterday.toDateString()) return `Вчера, ${time}`
  return `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${time}`
}

// Чип даты события в правой панели: число + месяц в две строки.
function eventChip(iso: string): { day: string; month: string } {
  const d = new Date(iso)
  return {
    day: String(d.getDate()),
    month: d.toLocaleDateString('ru-RU', { month: 'short' }).replace('.', ''),
  }
}

function DesktopHome() {
  const nav = useNavigate()
  const { user, token, onUserUpdate } = useAppCtx()
  const voice = useVoiceCtx()
  const {
    conversations,
    unreadDms,
    unreadGroupDms,
    unreadByServer,
    groupDms,
    online,
    nameOf,
    friends,
    servers,
    statusOf,
    setStatus,
    voiceChannelOf,
    voiceState,
  } = useAppData()

  // Профиль и статус (правая панель): кастомный статус + «Не беспокоить» (meName объявлен ниже)
  const myStatus = statusOf(user.id) || ''
  const [statusDraft, setStatusDraft] = useState(myStatus)
  // Один раз засеваем поле статусом, который приходит в presence уже после монтирования
  const statusSeeded = useRef(false)
  useEffect(() => {
    if (!statusSeeded.current && myStatus) {
      setStatusDraft(myStatus)
      statusSeeded.current = true
    }
  }, [myStatus])
  const statusDirty = statusDraft.trim() !== myStatus
  function saveMyStatus() {
    void setStatus(statusDraft.trim()).catch(() => {})
  }
  function clearMyStatus() {
    setStatusDraft('')
    void setStatus('').catch(() => {})
  }
  async function toggleDnd() {
    try {
      const d = await api.updateNotificationPrefs({ dndEnabled: !user.dndEnabled }, token)
      onUserUpdate(d.user)
    } catch {
      /* игнор — не критично */
    }
  }

  // Большая карточка профиля и настройки — по клику на верх карточки в правой панели.
  const [profileOpen, setProfileOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Создание сообщества/группы прямо из заголовков левой колонки.
  const [createCommunityOpen, setCreateCommunityOpen] = useState(false)
  const [createGroupOpen, setCreateGroupOpen] = useState(false)
  const [addFriendOpen, setAddFriendOpen] = useState(false)

  const [events, setEvents] = useState<UpcomingEvent[]>([])
  useEffect(() => {
    api
      .upcomingEvents(token)
      .then((d) => setEvents(d.events))
      .catch(() => {})
  }, [token])

  // Лента последних обсуждений по всем сообществам пользователя
  const [discussions, setDiscussions] = useState<RecentDiscussion[]>([])
  useEffect(() => {
    if (servers.length === 0) {
      setDiscussions([])
      return
    }
    let cancelled = false
    void Promise.all(
      servers.map((s) =>
        api
          .listDiscussions(s.id, token)
          .then((d) =>
            (
              d.discussions as Array<{
                id: string
                title: string
                preview?: string
                tags?: string[]
                author?: PersonUser | null
                posts: number
                updatedAt: string
                pinned: boolean
              }>
            ).map((x) => ({
              id: x.id,
              serverId: s.id,
              serverName: s.name,
              serverAvatarUrl: s.avatarUrl,
              title: x.title,
              preview: x.preview || '',
              tags: x.tags || [],
              author: x.author || null,
              posts: x.posts,
              updatedAt: x.updatedAt,
              pinned: x.pinned,
            }))
          )
          .catch(() => [] as RecentDiscussion[])
      )
    ).then((lists) => {
      if (cancelled) return
      const all = lists.flat().sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
      setDiscussions(all)
    })
    return () => {
      cancelled = true
    }
  }, [servers, token])
  function joinEvent(ev: UpcomingEvent) {
    if (ev.channelId) voice.joinChannel(ev.channelId, ev.title)
  }

  const meName = user.displayName || user.username
  const recentConvos = conversations.slice(0, 3)
  const onlineFriends = friends.filter((f) => online.has(f.id))

  // Карточка человека по id: в голосовых состояниях аватара нет, берём его из уже
  // загруженных участников сообществ и списка друзей.
  const peopleById = useMemo(() => {
    const map = new Map<string, PersonUser>()
    for (const f of friends) map.set(f.id, f)
    for (const s of servers) for (const m of s.members) if (!map.has(m.id)) map.set(m.id, m)
    return map
  }, [friends, servers])

  // «Сейчас в эфире»: занятые голосовые каналы моих сообществ.
  const liveVoice = useMemo(() => {
    const rooms: {
      channelId: string
      channelName: string
      serverId: string
      serverName: string
      members: { id: string; name: string; avatarUrl?: string | null }[]
    }[] = []
    for (const s of servers) {
      for (const c of s.channels) {
        const members = voiceState[c.id] || []
        if (members.length === 0) continue
        rooms.push({
          channelId: c.id,
          channelName: c.name,
          serverId: s.id,
          serverName: s.name,
          members: members.map((m) => ({
            id: m.userId,
            name: nameOf(m),
            avatarUrl: peopleById.get(m.userId)?.avatarUrl,
          })),
        })
      }
    }
    return rooms.sort((a, b) => b.members.length - a.members.length)
  }, [servers, voiceState, nameOf, peopleById])

  // Друзья в личном звонке: зайти к ним нельзя, но видно, что человек занят.
  const friendsInCall = useMemo(
    () => friends.filter((f) => (voiceChannelOf(f.id) || '').startsWith('dmcall:')),
    [friends, voiceChannelOf]
  )

  function renderConvo(c: Conversation) {
    const id = c.user.id
    const unread = unreadDms[id]
    const on = online.has(id)
    return (
      <button className={cx('hm-convo', !!unread && 'unread')} key={id} onClick={() => nav(`/messages/${id}`)}>
        <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={42} online={on} />
        <div className="hm-convo-info">
          <div className="hm-convo-top">
            <span className="hm-convo-name">{nameOf(c.user)}</span>
            {unread ? <span className="hm-new-badge">новое</span> : null}
            <span className="hm-convo-time">{convoTime(c.lastAt)}</span>
          </div>
          <div className="hm-convo-bottom">
            <span className="hm-convo-last">
              <ConversationPreview convo={c} />
            </span>
            {unread ? <span className="hm-unread">{unread > 99 ? '99+' : unread}</span> : null}
          </div>
        </div>
      </button>
    )
  }

  // ---------- Левая колонка: сообщества и группы ----------
  const sidebar = (
    <div className="hm-side">
      <div className="hm-side-head">
        <h2>Сообщества</h2>
        {/* Плюс создаёт сразу, стрелка ведёт к полному списку — раньше плюс делал
            второе, и создание пряталось за лишним переходом. */}
        <span className="hm-side-acts">
          <button className="hm-side-act" title="Создать сообщество" onClick={() => setCreateCommunityOpen(true)}>
            <Icon name="plus" size={20} />
          </button>
          <button className="hm-side-act" title="Все сообщества" onClick={() => nav('/communities')}>
            <Icon name="chevron-right" size={20} />
          </button>
        </span>
      </div>
      <div className="hm-side-list">
        {servers.length === 0 && <div className="hm-side-empty">Вы пока ни в одном сообществе</div>}
        {servers.map((s) => {
          const onlineCount = s.members.filter((m) => online.has(m.id)).length
          const unread = unreadByServer[s.id] || 0
          return (
            <button className="hm-side-row" key={s.id} onClick={() => nav(`/communities/${s.id}`)}>
              <Avatar name={s.name} url={s.avatarUrl} size={34} />
              <span className="hm-side-info">
                <span className="hm-side-name">{s.name}</span>
                <span className="hm-side-sub">
                  <i className="hm-dot" /> {onlineCount} в сети
                </span>
              </span>
              {unread > 0 && <span className="hm-side-badge">{unread > 99 ? '99+' : unread}</span>}
            </button>
          )
        })}
      </div>

      <div className="hm-side-head">
        <h2>Мои группы</h2>
        <span className="hm-side-acts">
          <button className="hm-side-act" title="Создать группу" onClick={() => setCreateGroupOpen(true)}>
            <Icon name="plus" size={20} />
          </button>
          {/* Открываем «Сообщения» сразу на вкладке «Группы» — раздел тут про них. */}
          <button className="hm-side-act" title="Все группы" onClick={() => nav('/messages?tab=groups')}>
            <Icon name="chevron-right" size={20} />
          </button>
        </span>
      </div>
      <div className="hm-side-list">
        {groupDms.length === 0 && <div className="hm-side-empty">Групповых чатов пока нет</div>}
        {groupDms.slice(0, 8).map((g) => {
          const unread = unreadGroupDms[g.id] || g.unreadCount || 0
          return (
            <button className="hm-side-row" key={g.id} onClick={() => nav(`/messages/group/${g.id}`)}>
              <Avatar name={g.name} url={g.avatarUrl} size={34} />
              <span className="hm-side-info">
                <span className="hm-side-name">{g.name}</span>
                <span className="hm-side-sub">
                  {g.members.length} {plural(g.members.length, 'участник', 'участника', 'участников')}
                </span>
              </span>
              {unread > 0 && <span className="hm-side-badge">{unread > 99 ? '99+' : unread}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )

  // ---------- Правая колонка: профиль, события, друзья ----------
  const right = (
    <div>
      <div className="hm-rp-card hm-me">
        {/* Верх карточки открывает большую карточку профиля. Кнопкой сделана только
            эта часть: ниже живут поле статуса и тумблер «Не беспокоить», и обёрнутые
            в кнопку они перестали бы работать. Аватар внутри кнопки — картинкой, без
            своего лайтбокса: два разных действия на одном клике сбивают с толку. */}
        <button className="hm-me-open" onClick={() => setProfileOpen(true)} title="Открыть профиль">
          <span className="hm-me-cover" />
          <Avatar name={meName} url={user.avatarUrl} size={72} className="hm-me-avatar" />
          <span className="hm-me-name">{meName}</span>
          <span className={cx('hm-me-presence', user.dndEnabled && 'dnd')}>
            <i /> {user.dndEnabled ? 'Не беспокоить' : 'В сети'}
          </span>
        </button>
        <div className="hm-me-status">
          <Icon name="edit" size={15} />
          <input
            className="hm-me-status-input"
            value={statusDraft}
            onChange={(e) => setStatusDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                saveMyStatus()
                e.currentTarget.blur()
              }
            }}
            placeholder="Чем занят?"
            maxLength={80}
          />
          {statusDirty ? (
            <button className="hm-me-status-save" title="Сохранить" onClick={saveMyStatus}>
              <Icon name="check" size={16} />
            </button>
          ) : (
            !!statusDraft && (
              <button className="hm-me-status-save" title="Очистить статус" onClick={clearMyStatus}>
                <Icon name="close" size={15} />
              </button>
            )
          )}
        </div>
        <label className="hm-me-dnd">
          <span className="hm-me-dnd-text">
            <Icon name="moon" size={16} /> Не беспокоить
          </span>
          <input type="checkbox" className="toggle-switch" checked={!!user.dndEnabled} onChange={toggleDnd} />
        </label>
      </div>

      <div className="hm-rp-title">Ближайшие события</div>
      <div className="hm-rp-card hm-events">
        {events.length === 0 && <div className="hm-rp-empty">Событий пока нет — они появятся здесь</div>}
        {events.slice(0, 5).map((ev) => {
          const chip = eventChip(ev.startAt)
          const here = !!ev.channelId && voice.voiceChannelId === ev.channelId
          return (
            <div className={cx('hm-ev', ev.live && 'live')} key={ev.id}>
              <span className="hm-ev-chip">
                <b>{chip.day}</b>
                <i>{chip.month}</i>
              </span>
              <span className="hm-ev-info">
                <span className="hm-ev-title">{ev.title}</span>
                <span className="hm-ev-meta">
                  {formatEventWhen(ev.startAt)} · {ev.serverName}
                </span>
              </span>
              <span className="hm-ev-side">
                <span className="hm-ev-going">
                  <Icon name="friends" size={12} /> {ev.going}
                </span>
                {ev.channelId ? (
                  here ? (
                    <span className="hm-rp-here">Вы здесь</span>
                  ) : (
                    <button className="hm-ev-join" onClick={() => joinEvent(ev)}>
                      {ev.live ? 'Войти' : 'Зайти'}
                    </button>
                  )
                ) : null}
              </span>
            </div>
          )
        })}
      </div>

      <div className="hm-rp-title hm-rp-title-row">
        Друзья в сети
        <button className="hm-side-act" title="Добавить друга" onClick={() => setAddFriendOpen(true)}>
          <Icon name="user-plus" size={23} />
        </button>
      </div>
      <div className="hm-rp-card">
        {onlineFriends.length === 0 && <div className="hm-rp-empty">Сейчас никого нет в сети</div>}
        {onlineFriends.slice(0, 6).map((f) => (
          <div className="hm-rp-item" key={f.id}>
            <Avatar name={nameOf(f)} url={f.avatarUrl} size={32} online />
            <div className="hm-rp-item-info">
              <div className="hm-rp-item-name">{nameOf(f)}</div>
              {/* Это список тех, кто СЕЙЧАС в сети, а не лобби голосовых: под именем —
                  его собственный статус, а не «где сидит». */}
              <div className="hm-rp-item-sub">{statusOf(f.id) || 'в сети'}</div>
            </div>
            <button
              className="hm-rp-icon"
              title="Написать"
              aria-label={`Написать: ${nameOf(f)}`}
              onClick={() => nav(`/messages/${f.id}`)}
            >
              <Icon name="chat" size={16} />
            </button>
            <button
              className="hm-rp-icon"
              title="Позвонить"
              aria-label={`Позвонить: ${nameOf(f)}`}
              onClick={() => voice.startCall(f)}
            >
              <Icon name="phone" size={16} />
            </button>
          </div>
        ))}
        <button className="hm-rp-link" onClick={() => nav('/friends')}>
          Все друзья ›
        </button>
      </div>
    </div>
  )

  return (
    <PageShell sidebar={sidebar} right={right} className="hm-shell" centerClassName="hm-center">
      {profileOpen && (
        <MyProfileModal
          onClose={() => setProfileOpen(false)}
          onEdit={() => {
            setProfileOpen(false)
            setSettingsOpen(true)
          }}
        />
      )}
      {settingsOpen && <SettingsModal initialTab="profile" onClose={() => setSettingsOpen(false)} />}
      {createCommunityOpen && <CreateCommunityModal onClose={() => setCreateCommunityOpen(false)} />}
      {createGroupOpen && <CreateGroupDmModal onClose={() => setCreateGroupOpen(false)} />}
      {addFriendOpen && <AddFriendModal onClose={() => setAddFriendOpen(false)} />}
      <div className="hm-sec-head first">
        <h2>Сейчас в голосовом</h2>
        <button className="hm-sec-link" onClick={() => nav('/communities')}>
          Все голосовые <Icon name="chevron-right" size={15} />
        </button>
      </div>
      <div className="hm-live">
        {liveVoice.length === 0 && friendsInCall.length === 0 && (
          <div className="hm-live-empty">
            <span className="hm-live-empty-ic">
              <Icon name="headphones" size={22} />
            </span>
            <div className="hm-live-empty-text">
              <div className="hm-live-empty-title">В голосовых тихо</div>
              <div className="hm-live-empty-sub">Зайдите первым — остальные подтянутся</div>
            </div>
            <button className="hm-live-join" onClick={() => nav('/communities')}>
              Открыть сообщества
            </button>
          </div>
        )}
        {liveVoice.slice(0, 4).map((room) => {
          const here = voice.voiceChannelId === room.channelId
          return (
            <div className="hm-live-card" key={room.channelId}>
              <div className="hm-live-people">
                {room.members.slice(0, 3).map((m) => (
                  <span className="hm-live-person" key={m.id}>
                    <Avatar name={m.name} url={m.avatarUrl} size={44} />
                    <span className="hm-live-person-name">{m.name}</span>
                  </span>
                ))}
                {room.members.length > 3 && <span className="hm-live-more">+{room.members.length - 3}</span>}
              </div>
              <div className="hm-live-body">
                <div className="hm-live-title">
                  <Icon name="headphones" size={14} /> {room.channelName}
                </div>
                <div className="hm-live-sub">{room.serverName}</div>
              </div>
              {here ? (
                <span className="hm-live-here">Вы здесь</span>
              ) : (
                <button className="hm-live-join" onClick={() => voice.joinChannel(room.channelId, room.channelName)}>
                  Присоединиться
                </button>
              )}
            </div>
          )
        })}
        {friendsInCall.slice(0, 2).map((f) => (
          <div className="hm-live-card" key={f.id}>
            <div className="hm-live-people">
              <span className="hm-live-person">
                <Avatar name={nameOf(f)} url={f.avatarUrl} size={44} online />
                <span className="hm-live-person-name">{nameOf(f)}</span>
              </span>
            </div>
            <div className="hm-live-body">
              <div className="hm-live-title">
                <Icon name="phone" size={14} /> В личном звонке
              </div>
              <div className="hm-live-sub">{statusOf(f.id) || 'Занят разговором'}</div>
            </div>
            <button className="hm-live-join ghost" onClick={() => nav(`/messages/${f.id}`)}>
              Написать
            </button>
          </div>
        ))}
      </div>

      <div className="hm-sec-head">
        <h2>Продолжить общение</h2>
        <button className="hm-sec-link" onClick={() => nav('/messages')}>
          Все сообщения <Icon name="chevron-right" size={15} />
        </button>
      </div>
      <div className="hm-list">
        {recentConvos.length ? (
          recentConvos.map(renderConvo)
        ) : (
          <div className="hm-empty">Пока нет диалогов — начните общение во вкладке «Друзья»</div>
        )}
      </div>

      <div className="hm-sec-head">
        <h2>Лента сообществ</h2>
        <button className="hm-sec-link" onClick={() => nav('/communities')}>
          Все сообщества <Icon name="chevron-right" size={15} />
        </button>
      </div>
      <div className="hm-feed">
        {/* Пустая лента у нового аккаунта занимала полэкрана серым текстом. Даём
            заметное действие: без сообществ — найти или создать, с ними — открыть сообщества. */}
        {discussions.length === 0 && (
          <div className="hm-feed-empty">
            <span className="hm-feed-empty-ic">
              <Icon name={servers.length === 0 ? 'communities' : 'message-plus'} size={26} />
            </span>
            <div className="hm-feed-empty-title">
              {servers.length === 0 ? 'Здесь появится лента ваших сообществ' : 'В обсуждениях пока пусто'}
            </div>
            <div className="hm-feed-empty-sub">
              {servers.length === 0
                ? 'Вступите в сообщество — его обсуждения, события и голосовые будут собираться на этом экране'
                : 'Начните тему первым — её увидят все участники'}
            </div>
            <div className="hm-feed-empty-actions">
              <button className="hm-feed-empty-cta primary" onClick={() => nav('/communities')}>
                <Icon name={servers.length === 0 ? 'search' : 'plus'} size={17} />
                {servers.length === 0 ? 'Найти сообщество' : 'Открыть сообщества'}
              </button>
              {servers.length === 0 && (
                <button className="hm-feed-empty-cta primary" onClick={() => setCreateCommunityOpen(true)}>
                  <Icon name="community-plus" size={17} />
                  Создать сообщество
                </button>
              )}
            </div>
          </div>
        )}
        {discussions.slice(0, 6).map((d) => (
          <article className="hm-post" key={d.id}>
            <header className="hm-post-head">
              <Avatar name={d.serverName} url={d.serverAvatarUrl} size={38} />
              <div className="hm-post-who">
                <div className="hm-post-server">
                  {d.serverName}
                  {d.pinned && <Icon name="pin" size={12} className="hm-post-pin" />}
                </div>
                <div className="hm-post-when">
                  {d.author ? `${nameOf(d.author)} · ` : ''}
                  {communityActivity(d.updatedAt)}
                </div>
              </div>
            </header>
            <button className="hm-post-body" onClick={() => nav(`/communities/${d.serverId}/discussions/${d.id}`)}>
              <div className="hm-post-title">{d.title}</div>
              {d.preview && <div className="hm-post-text">{d.preview}</div>}
              {d.tags.length > 0 && (
                <div className="hm-post-tags">
                  {d.tags.slice(0, 4).map((t) => (
                    <span className="hm-post-tag" key={t}>
                      #{t}
                    </span>
                  ))}
                </div>
              )}
            </button>
            <footer className="hm-post-foot">
              <span className="hm-post-stat">
                <Icon name="chat" size={15} /> {d.posts} {plural(d.posts, 'сообщение', 'сообщения', 'сообщений')}
              </span>
              <button className="hm-post-open" onClick={() => nav(`/communities/${d.serverId}/discussions/${d.id}`)}>
                Открыть обсуждение <Icon name="chevron-right" size={14} />
              </button>
            </footer>
          </article>
        ))}
      </div>
    </PageShell>
  )
}

// Диспетчер: новичку — экран первого входа, дальше на узких экранах отдельный
// мобильный экран, иначе десктопный дашборд.
export default function HomePage() {
  const isMobile = useIsMobile()
  const isNewcomer = useIsNewcomer()
  if (isNewcomer) return isMobile ? <MobileWelcome /> : <WelcomeHome />
  return isMobile ? <MobileHome /> : <DesktopHome />
}

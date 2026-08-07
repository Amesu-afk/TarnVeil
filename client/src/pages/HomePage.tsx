import { lazy, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import EmojiImg from '../components/EmojiImg'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { api } from '../lib/api'
import { formatEventWhen, formatTime, renderPreview, plural, convoTime, greetingWord } from '../lib/format'
import { attachmentPreview } from '../lib/messagePreview'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Conversation } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../lib/useIsMobile'
import { useIsNewcomer } from '../lib/useWelcome'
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
  title: string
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

function communityRole(role?: string): string | null {
  if (role === 'owner') return 'Владелец'
  if (role === 'admin') return 'Админ'
  if (role === 'moderator') return 'Модератор'
  return null
}

function DesktopHome() {
  const nav = useNavigate()
  const { user, token, onUserUpdate } = useAppCtx()
  const voice = useVoiceCtx()
  const { conversations, unreadDms, unreadGroupDms, online, nameOf, friends, servers, statusOf, setStatus, voiceChannelOf } =
    useAppData()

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

  const [events, setEvents] = useState<UpcomingEvent[]>([])
  useEffect(() => {
    api
      .upcomingEvents(token)
      .then((d) => setEvents(d.events))
      .catch(() => {})
  }, [token])
  const nextEvent = events[0]

  // Лента последних обсуждений по всем сообществам пользователя
  const [discussions, setDiscussions] = useState<RecentDiscussion[]>([])
  useEffect(() => {
    if (servers.length === 0) {
      setDiscussions([])
      return
    }
    let cancelled = false
    Promise.all(
      servers.map((s) =>
        api
          .listDiscussions(s.id, token)
          .then((d) =>
            (d.discussions as Array<{ id: string; title: string; posts: number; updatedAt: string; pinned: boolean }>).map(
              (x) => ({
                id: x.id,
                serverId: s.id,
                serverName: s.name,
                title: x.title,
                posts: x.posts,
                updatedAt: x.updatedAt,
                pinned: x.pinned,
              })
            )
          )
          .catch(() => [] as RecentDiscussion[])
      )
    ).then((lists) => {
      if (cancelled) return
      const all = lists
        .flat()
        .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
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
  const totalUnread = Object.values(unreadDms).reduce((a, b) => a + b, 0) + Object.values(unreadGroupDms).reduce((a, b) => a + b, 0)
  const recentConvos = conversations.slice(0, 4)
  const onlineFriends = friends.filter((f) => online.has(f.id))

  // Активность в голосе: в каком канале/звонке друг и можно ли «Зайти»
  function voiceJoinInfo(userId: string): { label: string; channel: { id: string; name: string } | null } | null {
    const ch = voiceChannelOf(userId)
    if (!ch) return null
    if (ch.startsWith('dmcall:')) return { label: 'В звонке', channel: null }
    const found = servers.flatMap((s) => s.channels).find((c) => c.id === ch)
    return { label: 'В голосе', channel: found ? { id: found.id, name: found.name } : null }
  }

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
              {c.lastContent ? renderPreview(c.lastContent, id) : attachmentPreview({ attachmentUrl: c.lastAttachmentUrl, attachmentName: c.lastAttachmentName, attachmentType: c.lastAttachmentType }) || '—'}
            </span>
            {unread ? <span className="hm-unread">{unread > 99 ? '99+' : unread}</span> : null}
          </div>
        </div>
        <span className="hm-tag">
          <Icon name="chat" size={14} /> Личные сообщения
        </span>
      </button>
    )
  }

  const right = (
    <div>
      <div className="hm-rp-title">Профиль</div>
      <div className="hm-rp-card hm-me">
        <div className="hm-me-top">
          <ExpandableAvatar name={meName} url={user.avatarUrl} size={46} />
          <div className="hm-me-id">
            <div className="hm-me-name">{meName}</div>
            <div className={cx('hm-me-presence', user.dndEnabled && 'dnd')}>
              <i /> {user.dndEnabled ? 'Не беспокоить' : 'В сети'}
            </div>
          </div>
        </div>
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

      <div className="hm-rp-title">Сегодня</div>
      {nextEvent ? (
        <div className="hm-rp-card">
          <div className="hm-event-head">
            <span className="hm-today-ic">
              <Icon name={nextEvent.live ? 'headphones' : 'bell'} size={20} />
            </span>
            <div>
              <div className="hm-event-tag">{nextEvent.live ? 'Сейчас идёт' : 'Предстоящее событие'}</div>
              <div className="hm-today-name">{nextEvent.title}</div>
            </div>
          </div>
          <div className="hm-event-meta">
            {formatEventWhen(nextEvent.startAt)} · {nextEvent.serverName}
          </div>
          <div className="hm-event-foot">
            <span className="hm-event-going">{nextEvent.going} идут</span>
            {nextEvent.channelId && (
              voice.voiceChannelId === nextEvent.channelId ? (
                <span className="hm-rp-here">Вы здесь</span>
              ) : (
                <button className="hm-event-join" onClick={() => joinEvent(nextEvent)}>
                  Войти
                </button>
              )
            )}
          </div>
        </div>
      ) : (
        <div className="hm-rp-card hm-today">
          <span className="hm-today-ic">
            <Icon name="bell" size={20} />
          </span>
          <div>
            <div className="hm-today-name">Событий пока нет</div>
            <div className="hm-today-sub">Встречи появятся здесь</div>
          </div>
        </div>
      )}

      <div className="hm-rp-card">
        <div className="hm-rp-head">
          <Icon name="friends" size={16} /> Активность друзей
        </div>
        {onlineFriends.length === 0 && <div className="hm-rp-empty">Сейчас никого нет в сети</div>}
        {onlineFriends.slice(0, 6).map((f) => {
          const vi = voiceJoinInfo(f.id)
          return (
            <div className="hm-rp-item" key={f.id}>
              <Avatar name={nameOf(f)} url={f.avatarUrl} size={32} online />
              <div className="hm-rp-item-info">
                <div className="hm-rp-item-name">{nameOf(f)}</div>
                <div className={cx('hm-rp-item-sub', vi && 'voice')}>
                  {vi ? (
                    <>
                      <Icon name="headphones" size={12} /> {vi.label}
                    </>
                  ) : (
                    statusOf(f.id) || 'в сети'
                  )}
                </div>
              </div>
              {vi && vi.channel && (
                voice.voiceChannelId === vi.channel.id ? (
                  // Мы уже в этой комнате — звать нас туда же незачем.
                  <span className="hm-rp-here">Вы здесь</span>
                ) : (
                  <button className="hm-rp-join" onClick={() => voice.joinChannel(vi.channel!.id, vi.channel!.name)}>
                    Зайти
                  </button>
                )
              )}
            </div>
          )
        })}
        <button className="hm-rp-link" onClick={() => nav('/friends')}>
          Все друзья ›
        </button>
      </div>
    </div>
  )

  return (
    <PageShell right={right} className="hm-shell" centerClassName="hm-center">
      <div className="hm-greet">
        <h1>
          {greetingWord()}, {meName} <EmojiImg em="👋" className="hm-greet-wave" />
        </h1>
        <p>Всё важное в одном месте</p>
      </div>

      <div className="hm-cards">
        <button className="hm-card" onClick={() => nav('/messages')}>
          <span className="hm-card-ic purple">
            <Icon name="chat" size={22} />
          </span>
          <div className="hm-card-main">
            <div className="hm-card-label">Сообщения</div>
            <div className="hm-card-num">{totalUnread}</div>
            <div className="hm-card-sub">непрочитанных</div>
          </div>
          <span className="hm-card-go">
            Открыть сообщения <Icon name="chevron-right" size={16} />
          </span>
        </button>
        <button className="hm-card" onClick={() => nav('/communities')}>
          <span className="hm-card-ic blue">
            <Icon name="communities" size={22} />
          </span>
          <div className="hm-card-main">
            <div className="hm-card-label">Сообщества</div>
            <div className="hm-card-num">{servers.length}</div>
            <div className="hm-card-sub">{plural(servers.length, 'сообщество', 'сообщества', 'сообществ')}</div>
          </div>
          <span className="hm-card-go">
            Перейти <Icon name="chevron-right" size={16} />
          </span>
        </button>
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

      {servers.length > 0 && (
        <>
          <div className="hm-sec-head">
            <h2>Ваши сообщества</h2>
            <button className="hm-sec-link" onClick={() => nav('/communities')}>
              Все сообщества <Icon name="chevron-right" size={15} />
            </button>
          </div>
          <div className="hm-list">
            {servers.slice(0, 3).map((s) => {
              const myRole = communityRole(s.members.find((m) => m.id === user.id)?.role)
              const onlineCount = s.members.filter((m) => online.has(m.id)).length
              const latest = discussions.find((d) => d.serverId === s.id)
              return (
                <button className="hm-comm" key={s.id} onClick={() => nav(`/communities/${s.id}`)}>
                  <Avatar name={s.name} url={s.avatarUrl} size={52} />
                  <div className="hm-comm-info">
                    <div className="hm-comm-title-row">
                      <div className="hm-comm-name">{s.name}</div>
                      {myRole && <span className="hm-role-badge">{myRole}</span>}
                    </div>
                    <div className="hm-comm-sub">
                      {s.description || 'Пространство для общения и обсуждений'}
                    </div>
                  </div>
                  <div className="hm-comm-members">
                    <span>{s.members.length} {plural(s.members.length, 'участник', 'участника', 'участников')}</span>
                    <span className="hm-comm-online"><i /> {onlineCount} онлайн</span>
                  </div>
                  <div className="hm-comm-last">
                    <span>Последний пост</span>
                    <strong>{communityActivity(latest?.updatedAt)}</strong>
                  </div>
                  <Icon name="chevron-right" size={18} className="hm-comm-arrow" />
                </button>
              )
            })}
          </div>
        </>
      )}

      {discussions.length > 0 && (
        <>
          <div className="hm-sec-head">
            <h2>В сообществах</h2>
            <button className="hm-sec-link" onClick={() => nav('/communities')}>
              Все сообщества <Icon name="chevron-right" size={15} />
            </button>
          </div>
          <div className="hm-list">
            {discussions.slice(0, 5).map((d) => (
              <button
                className="hm-disc"
                key={d.id}
                onClick={() => nav(`/communities/${d.serverId}/discussions/${d.id}`)}
              >
                <span className="hm-disc-ic">
                  <Icon name="chat" size={18} />
                </span>
                <div className="hm-disc-info">
                  <div className="hm-disc-title">
                    {d.pinned && <Icon name="pin" size={12} className="hm-disc-pin" />}
                    {d.title}
                  </div>
                  <div className="hm-disc-sub">
                    {d.serverName} · {d.posts} {plural(d.posts, 'сообщение', 'сообщения', 'сообщений')}
                  </div>
                </div>
                <Icon name="chevron-right" size={18} className="hm-comm-arrow" />
              </button>
            ))}
          </div>
        </>
      )}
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

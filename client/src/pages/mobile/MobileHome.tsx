import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import ThemePicker from '../../shell/ThemePicker'
import { Capacitor } from '@capacitor/core'
import { NotificationsList, useNotifCount } from '../../shell/Notifications'
import SettingsModal from '../../shell/SettingsModal'
import { api, fileUrl } from '../../lib/api'
import { cx } from '../../lib/ui'
import { formatAgo, formatEventWhen, formatTime, renderPreview } from '../../lib/format'
import { attachmentPreview } from '../../lib/messagePreview'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Conversation, type PersonUser } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import { useQuickSearch } from '../../lib/useQuickSearch'
import './mobile-ui.css'
import './home.mobile.css'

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

// Мелкие хелперы — зеркалят логику десктопной HomePage (вынесем в общий модуль при миграции).
function greetingWord(): string {
  const h = new Date().getHours()
  if (h < 5) return 'Доброй ночи'
  if (h < 12) return 'Доброе утро'
  if (h < 18) return 'Добрый день'
  return 'Добрый вечер'
}
function convoTime(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const y = new Date()
  y.setDate(y.getDate() - 1)
  if (d.toDateString() === now.toDateString()) return formatTime(iso)
  if (d.toDateString() === y.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
}
function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return one
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return few
  return many
}

// Мобильный экран «Главная» — отдельная композиция под узкую раскладку (одна колонка).
// Данные и хуки общие с десктопом, отличается только подача.
export default function MobileHome() {
  const nav = useNavigate()
  const { user, token } = useAppCtx()
  const voice = useVoiceCtx()
  const { conversations, unreadDms, online, nameOf, friends, servers, statusOf, lastSeenLabel } = useAppData()

  const [events, setEvents] = useState<UpcomingEvent[]>([])
  useEffect(() => {
    api
      .upcomingEvents(token)
      .then((d) => setEvents(d.events))
      .catch(() => {})
  }, [token])
  const nextEvent = events[0]
  const [calOpen, setCalOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profile, setProfile] = useState<PersonUser | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQ, setSearchQ] = useState('')
  const notifCount = useNotifCount()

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
            (
              d.discussions as Array<{ id: string; title: string; posts: number; updatedAt: string; pinned: boolean }>
            ).map((x) => ({
              id: x.id,
              serverId: s.id,
              serverName: s.name,
              title: x.title,
              posts: x.posts,
              updatedAt: x.updatedAt,
              pinned: x.pinned,
            }))
          )
          .catch(() => [] as RecentDiscussion[])
      )
    ).then((lists) => {
      if (cancelled) return
      const all = lists
        .flat()
        .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
        .slice(0, 4)
      setDiscussions(all)
    })
    return () => {
      cancelled = true
    }
  }, [servers, token])

  const meName = user.displayName || user.username
  const totalUnread = Object.values(unreadDms).reduce((a, b) => a + b, 0)
  const recentConvos = conversations.slice(0, 3)
  const onlineFriends = friends.filter((f) => online.has(f.id)).slice(0, 2)

  // Люди/диалоги/сообщества — по уже загруженным данным; contentHits — реальный запрос
  // к серверу (посты форума + обсуждения), см. useQuickSearch (общий с десктопным TopNav).
  const sq = searchQ.trim().toLowerCase()
  const { peopleHits, convoHits, serverHits, contentHits, hasHits } = useQuickSearch(sq)
  function goSearch(path: string) {
    setSearchOpen(false)
    setSearchQ('')
    nav(path)
  }

  const headerActions = (
    <>
      <button className="m-iconbtn" aria-label="Поиск" onClick={() => setSearchOpen(true)}>
        <Icon name="search" size={20} />
      </button>
      {!Capacitor.isNativePlatform() && (
        <a className="m-iconbtn download" href={fileUrl('/download/tarnveil.apk')} download aria-label="Скачать для Android">
          <Icon name="download" size={20} />
        </a>
      )}
      <ThemePicker btnClass="m-iconbtn" />
      <button className="m-iconbtn" aria-label="Уведомления" onClick={() => setNotifOpen(true)}>
        <Icon name="bell" size={20} />
        {notifCount > 0 && <span className="notif-badge">{notifCount > 99 ? '99+' : notifCount}</span>}
      </button>
      <button className="m-avatar-btn" aria-label="Настройки" onClick={() => setSettingsOpen(true)}>
        <Avatar name={meName} url={user.avatarUrl} size={38} online />
      </button>
    </>
  )

  function renderConvo(c: Conversation) {
    const id = c.user.id
    const unread = unreadDms[id]
    const on = online.has(id)
    return (
      <button className={cx('m-convo', !!unread && 'unread')} key={id} onClick={() => nav(`/messages/${id}`)}>
        <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={46} online={on} />
        <div className="m-convo-body">
          <div className="m-convo-top">
            <span className="m-convo-name">{nameOf(c.user)}</span>
            {unread ? <span className="m-new-badge">новое</span> : null}
            <span className="m-convo-time">{convoTime(c.lastAt)}</span>
          </div>
          <div className="m-convo-text">
            <span className="m-convo-last">
              {c.lastContent ? renderPreview(c.lastContent, c.user.id) : attachmentPreview({ attachmentUrl: c.lastAttachmentUrl, attachmentName: c.lastAttachmentName, attachmentType: c.lastAttachmentType }) || '—'}
            </span>
            {unread ? <span className="m-badge">{unread > 99 ? '99+' : unread}</span> : null}
          </div>
          <div className="m-convo-tag">
            <Icon name="chat" size={13} /> Личные сообщения
            <Icon name="chevron-right" size={14} className="m-convo-tag-arrow" />
          </div>
        </div>
      </button>
    )
  }

  return (
    <div className="m-screen">
      <MobileHeader large title={`${greetingWord()}, ${meName}`} subtitle="Рады видеть вас снова!" actions={headerActions} />

      {/* Карточки-сводки */}
      <div className="m-stats">
        <button className="m-stat" onClick={() => nav('/messages')}>
          <div className="m-stat-head">
            <span className="m-stat-ic purple">
              <Icon name="chat" size={22} />
            </span>
            <b className="m-stat-num">{totalUnread}</b>
          </div>
          <span className="m-stat-desc">
            {plural(totalUnread, 'непрочитанное', 'непрочитанных', 'непрочитанных')} личных сообщения
          </span>
          <span className="m-stat-go">Открыть сообщения</span>
        </button>

        <button className="m-stat" onClick={() => nav('/communities')}>
          <div className="m-stat-head">
            <span className="m-stat-ic blue">
              <Icon name="communities" size={22} />
            </span>
            <b className="m-stat-num">{servers.length}</b>
          </div>
          <span className="m-stat-desc">
            {plural(servers.length, 'сообщество', 'сообщества', 'сообществ')}
          </span>
          <span className="m-stat-go">Открыть сообщества</span>
        </button>
      </div>

      {/* Продолжить общение */}
      <div className="m-sec-head">
        <h2>Продолжить общение</h2>
        <button className="m-sec-link" onClick={() => nav('/messages')}>
          Все сообщения <Icon name="chevron-right" size={15} />
        </button>
      </div>
      {recentConvos.length ? (
        <div className="m-card">{recentConvos.map(renderConvo)}</div>
      ) : (
        <div className="m-empty">Пока нет диалогов — начните общение во вкладке «Друзья»</div>
      )}

      {/* В сообществах */}
      {discussions.length > 0 && (
        <>
          <div className="m-sec-head">
            <h2>В сообществах</h2>
            <button className="m-sec-link" onClick={() => nav('/communities')}>
              Все обсуждения <Icon name="chevron-right" size={15} />
            </button>
          </div>
          <div className="m-card">
            {discussions.map((d) => (
              <button
                className="m-disc"
                key={d.id}
                onClick={() => nav(`/communities/${d.serverId}/discussions/${d.id}`)}
              >
                <span className="m-disc-ic">
                  <Icon name="chat" size={20} />
                </span>
                <div className="m-disc-body">
                  <div className="m-disc-top">
                    <span className="m-disc-title">
                      {d.pinned && <Icon name="pin" size={12} className="m-disc-pin" />}
                      {d.title}
                    </span>
                    <span className="m-disc-time">{formatAgo(d.updatedAt)}</span>
                  </div>
                  <div className="m-disc-sub">
                    <Icon name="communities" size={13} /> {d.serverName} · {d.posts}{' '}
                    {plural(d.posts, 'сообщение', 'сообщения', 'сообщений')}
                  </div>
                </div>
                <Icon name="chevron-right" size={18} className="m-disc-arrow" />
              </button>
            ))}
          </div>
        </>
      )}

      {/* Сегодня */}
      <div className="m-sec-head">
        <h2>Сегодня</h2>
      </div>
      <div className="m-card">
        {nextEvent ? (
          <div className="m-today">
            <span className="m-today-ic">
              <Icon name={nextEvent.live ? 'headphones' : 'bell'} size={20} />
            </span>
            <div className="m-today-body">
              <div className="m-today-name">{nextEvent.title}</div>
              <div className="m-today-meta">
                {formatEventWhen(nextEvent.startAt)} · {nextEvent.durationMin} мин
              </div>
            </div>
            {nextEvent.channelId && (
              <button
                className="m-today-join"
                onClick={(e) => {
                  e.stopPropagation()
                  voice.joinChannel(nextEvent.channelId!, nextEvent.title)
                }}
              >
                Войти
              </button>
            )}
          </div>
        ) : null}

        {onlineFriends.map((f) => (
          <button
            type="button"
            className="m-today m-today-user"
            key={f.id}
            onClick={() => setProfile(f)}
            aria-label={`Открыть профиль ${nameOf(f)}`}
          >
            <Avatar name={nameOf(f)} url={f.avatarUrl} size={42} online />
            <div className="m-today-body">
              <div className="m-today-name">{nameOf(f)}</div>
              <div className="m-today-meta m-online">
                <i className="m-dot" /> {statusOf(f.id) || 'в сети'}
              </div>
            </div>
            <Icon name="chevron-right" size={18} className="m-today-arrow" />
          </button>
        ))}

        {!nextEvent && onlineFriends.length === 0 && <div className="m-today-empty">На сегодня ничего нет</div>}
      </div>

      {/* Все события всех моих сообществ */}
      <button className="m-calendar" onClick={() => setCalOpen(true)}>
        <Icon name="bell" size={18} />
        <span>Все события</span>
      </button>

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}

      {profile && (
        <Modal title="Профиль" onClose={() => setProfile(null)}>
          <div className="m-home-profile">
            <ExpandableAvatar name={nameOf(profile)} url={profile.avatarUrl} size={76} online={online.has(profile.id)} />
            <div className="m-home-profile-name">{nameOf(profile)}</div>
            <div className={cx('m-home-profile-status', online.has(profile.id) && 'online')}>
              {online.has(profile.id) ? statusOf(profile.id) || 'в сети' : lastSeenLabel(profile.id, profile.lastSeenAt)}
            </div>
            <button
              type="button"
              className="m-home-profile-action"
              onClick={() => {
                const person = profile
                setProfile(null)
                nav(`/messages/${person.id}`)
              }}
            >
              <Icon name="chat" size={17} /> Написать
            </button>
          </div>
        </Modal>
      )}

      {searchOpen && (
        <div className="m-sheet-overlay" onClick={() => setSearchOpen(false)}>
          <div className="m-sheet" role="dialog" aria-label="Поиск" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-grab" />
            <button className="m-sheet-x" onClick={() => setSearchOpen(false)} aria-label="Закрыть">
              <Icon name="close" size={20} />
            </button>
            <div className="m-search-box">
              <Icon name="search" size={18} />
              <input
                autoFocus
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Поиск людей, диалогов, сообществ"
              />
              {searchQ && (
                <button className="m-search-clear" aria-label="Очистить" onClick={() => setSearchQ('')}>
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>

            {!sq ? (
              <div className="m-search-hint">Введите имя пользователя или название сообщества</div>
            ) : !hasHits ? (
              <div className="m-search-hint">Ничего не найдено по «{searchQ.trim()}»</div>
            ) : (
              <div className="nt-list">
                {peopleHits.length > 0 && (
                  <>
                    <div className="nt-group-title">
                      <Icon name="friends" size={14} /> Люди
                    </div>
                    {peopleHits.map((f) => (
                      <button className="nt-item nt-item-btn" key={f.id} onClick={() => goSearch(`/messages/${f.id}`)}>
                        <Avatar name={nameOf(f)} url={f.avatarUrl} size={40} online={online.has(f.id)} />
                        <div className="nt-item-body">
                          <div className="nt-item-name">{nameOf(f)}</div>
                        </div>
                      </button>
                    ))}
                  </>
                )}
                {convoHits.length > 0 && (
                  <>
                    <div className="nt-group-title">
                      <Icon name="chat" size={14} /> Диалоги
                    </div>
                    {convoHits.map((c) => (
                      <button className="nt-item nt-item-btn" key={c.user.id} onClick={() => goSearch(`/messages/${c.user.id}`)}>
                        <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={40} online={online.has(c.user.id)} />
                        <div className="nt-item-body">
                          <div className="nt-item-name">{nameOf(c.user)}</div>
                          <div className="nt-item-sub">
                            {c.lastContent ? renderPreview(c.lastContent, c.user.id) : attachmentPreview({ attachmentUrl: c.lastAttachmentUrl, attachmentName: c.lastAttachmentName, attachmentType: c.lastAttachmentType }) || '—'}
                          </div>
                        </div>
                      </button>
                    ))}
                  </>
                )}
                {serverHits.length > 0 && (
                  <>
                    <div className="nt-group-title">
                      <Icon name="communities" size={14} /> Сообщества
                    </div>
                    {serverHits.map((s) => (
                      <button className="nt-item nt-item-btn" key={s.id} onClick={() => goSearch(`/communities/${s.id}`)}>
                        <Avatar name={s.name} size={40} />
                        <div className="nt-item-body">
                          <div className="nt-item-name">{s.name}</div>
                        </div>
                      </button>
                    ))}
                  </>
                )}
                {contentHits.length > 0 && (
                  <>
                    <div className="nt-group-title">
                      <Icon name="edit" size={14} /> Обсуждения
                    </div>
                    {contentHits.map((h) => (
                      <button
                        className="nt-item nt-item-btn"
                        key={`${h.kind}-${h.id}`}
                        onClick={() => goSearch(`/communities/${h.serverId}/discussions/${h.discussionId}`)}
                      >
                        <Avatar name={h.serverName} size={40} />
                        <div className="nt-item-body">
                          <div className="nt-item-name">{h.text}</div>
                          <div className="nt-item-sub">{h.serverName}</div>
                        </div>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {notifOpen && (
        <div className="m-sheet-overlay" onClick={() => setNotifOpen(false)}>
          <div className="m-sheet" role="dialog" aria-label="Уведомления" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-grab" />
            <button className="m-sheet-x" onClick={() => setNotifOpen(false)} aria-label="Закрыть">
              <Icon name="close" size={20} />
            </button>
            <div className="m-sheet-head">
              <h2>Уведомления</h2>
              <p>{notifCount > 0 ? `Новых: ${notifCount}` : 'Всё прочитано'}</p>
            </div>
            <NotificationsList onClose={() => setNotifOpen(false)} />
          </div>
        </div>
      )}

      {calOpen && (
        <div className="m-sheet-overlay" onClick={() => setCalOpen(false)}>
          <div className="m-sheet" role="dialog" aria-label="События" onClick={(e) => e.stopPropagation()}>
            <div className="m-sheet-grab" />
            <button className="m-sheet-x" onClick={() => setCalOpen(false)} aria-label="Закрыть">
              <Icon name="close" size={20} />
            </button>
            <div className="m-sheet-head">
              <h2>Ближайшие события</h2>
              <p>Во всех ваших сообществах</p>
            </div>
            {events.length === 0 ? (
              <div className="m-empty">Запланированных событий пока нет</div>
            ) : (
              <div className="m-card">
                {events.map((ev) => (
                  <div className="m-today" key={ev.id}>
                    <span className="m-today-ic">
                      <Icon name={ev.live ? 'headphones' : 'bell'} size={20} />
                    </span>
                    <div className="m-today-body">
                      <div className="m-today-name">{ev.title}</div>
                      <div className="m-today-meta">
                        {formatEventWhen(ev.startAt)} · {ev.serverName} · {ev.going} идут
                      </div>
                    </div>
                    {ev.channelId && (
                      <button
                        className="m-today-join"
                        onClick={() => {
                          voice.joinChannel(ev.channelId!, ev.title)
                          setCalOpen(false)
                        }}
                      >
                        Войти
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

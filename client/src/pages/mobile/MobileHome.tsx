import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import ThemePicker from '../../shell/ThemePicker'
import { Capacitor } from '@capacitor/core'
import { NotificationsList, useNotifCount } from '../../shell/Notifications'
import { useSettingsModal } from '../../shell/SettingsModalProvider'
import { api } from '../../lib/net/api'
import { ANDROID_APK_DOWNLOAD_URL } from '../../lib/updateSource'
import { cx } from '../../lib/ui'
import { formatAgo, formatEventWhen, plural, convoTime } from '../../lib/format'
import ConversationPreview from '../../components/chat/ConversationPreview'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Conversation, type PersonUser, useLastSeenLabel } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import { useQuickSearch, type SearchScope } from '../../hooks/useQuickSearch'
import { useUserProfile } from '../../components/ui/UserProfile'
import type { GlobalServerHit } from '../../lib/net/api'
import CommunityJoinModal from '../../components/search/CommunityJoinModal'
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
// Мобильный экран «Главная» — отдельная композиция под узкую раскладку (одна колонка).
// Данные и хуки общие с десктопом, отличается только подача.
export default function MobileHome() {
  const nav = useNavigate()
  const { user, token } = useAppCtx()
  const voice = useVoiceCtx()
  const { conversations, unreadDms, unreadSecretDms, online, nameOf, friends, servers, statusOf } = useAppData()
  const lastSeenLabel = useLastSeenLabel()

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
  const { openSettings, settingsModal } = useSettingsModal()
  const [profile, setProfile] = useState<PersonUser | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQ, setSearchQ] = useState('')
  const notifCount = useNotifCount()

  const [discussions, setDiscussions] = useState<RecentDiscussion[]>([])
  // Тот же приём, что на десктопе: reconnect пересоздаёт массив сообществ,
  // но запросы нужны только при реальной смене состава/названий.
  const serverCardsKey = useMemo(
    () => JSON.stringify(servers.map((s) => [s.id, s.name])),
    [servers]
  )
  const serverCards = useMemo(
    () => JSON.parse(serverCardsKey) as Array<[string, string]>,
    [serverCardsKey]
  )
  useEffect(() => {
    if (serverCards.length === 0) {
      setDiscussions([])
      return
    }
    let cancelled = false
    void Promise.all(
      serverCards.map(([serverId, serverName]) =>
        api
          .listDiscussions(serverId, token)
          .then((d) =>
            (
              d.discussions as Array<{ id: string; title: string; posts: number; updatedAt: string; pinned: boolean }>
            ).map((x) => ({
              id: x.id,
              serverId,
              serverName,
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
      setDiscussions((prev) => {
        const same = prev.length === all.length && prev.every((item, index) =>
          item.id === all[index].id &&
          item.updatedAt === all[index].updatedAt &&
          item.posts === all[index].posts &&
          item.title === all[index].title
        )
        return same ? prev : all
      })
    })
    return () => {
      cancelled = true
    }
  }, [serverCards, token])

  const meName = user.displayName || user.username
  const totalUnread =
    Object.values(unreadDms).reduce((a, b) => a + b, 0) +
    Object.values(unreadSecretDms).reduce((a, b) => a + b, 0)
  const recentConvos = conversations.slice(0, 3)
  const onlineFriends = friends.filter((f) => online.has(f.id)).slice(0, 2)

  // Люди/диалоги/сообщества — по уже загруженным данным; contentHits и глобальная выдача —
  // реальные запросы к серверу, см. useQuickSearch (общий с десктопным TopNav).
  const sq = searchQ.trim().toLowerCase()
  // По умолчанию «глобально» — как на десктопе; переключается тумблером в углу поля
  const [scope, setScope] = useState<SearchScope>('global')
  const [joinTarget, setJoinTarget] = useState<GlobalServerHit | null>(null)
  const { openUserProfile } = useUserProfile()
  const { peopleHits, convoHits, serverHits, contentHits, globalUsers, globalServers, hasHits, error, retry } = useQuickSearch(sq, scope)
  function goSearch(path: string) {
    setSearchOpen(false)
    setSearchQ('')
    void nav(path)
  }

  const headerActions = (
    <>
      <button className="m-iconbtn" aria-label="Поиск" onClick={() => setSearchOpen(true)}>
        <Icon name="search" size={20} />
      </button>
      {!Capacitor.isNativePlatform() && (
        <a className="m-iconbtn download" href={ANDROID_APK_DOWNLOAD_URL} aria-label="Скачать для Android">
          <Icon name="download" size={20} />
        </a>
      )}
      <ThemePicker btnClass="m-iconbtn" />
      <button className="m-iconbtn" aria-label="Уведомления" onClick={() => setNotifOpen(true)}>
        <Icon name="bell" size={20} />
        {notifCount > 0 && <span className="notif-badge">{notifCount > 99 ? '99+' : notifCount}</span>}
      </button>
      <button className="m-avatar-btn" aria-label="Настройки" onClick={() => openSettings()}>
        <Avatar name={meName} url={user.avatarUrl} size={38} online />
      </button>
    </>
  )

  function renderConvo(c: Conversation) {
    const id = c.user.id
    const unread = c.thread === 'secret' ? unreadSecretDms[id] : unreadDms[id]
    const on = online.has(id)
    return (
      <button
        className={cx('m-convo', !!unread && 'unread')}
        key={`${c.thread}:${id}`}
        onClick={() => nav(`/messages/${id}${c.thread === 'secret' ? '?thread=secret' : ''}`)}
      >
        <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={46} online={on} />
        <div className="m-convo-body">
          <div className="m-convo-top">
            <span className="m-convo-name">
              {nameOf(c.user)}
              {c.thread === 'secret' && <span title="Секретный чат"> 🔒</span>}
            </span>
            {unread ? <span className="m-new-badge">новое</span> : null}
            <span className="m-convo-time">{convoTime(c.lastAt)}</span>
          </div>
          <div className="m-convo-text">
            <span className="m-convo-last">
              <ConversationPreview convo={c} />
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
    <div className="m-screen m-home">
      {/* Без приветствия: на маленьком экране оно съедало первый экран, ничего не сообщая.
          Шапка остаётся ради ряда действий (поиск, уведомления, настройки). */}
      <MobileHeader large actions={headerActions} />

      {/* Сводка */}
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
              Все текстовые каналы <Icon name="chevron-right" size={15} />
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
              voice.voiceChannelId === nextEvent.channelId ? (
                // Мы уже в этой комнате — звать нас туда же незачем.
                <span className="m-today-here">Вы здесь</span>
              ) : (
                <button
                  className="m-today-join"
                  onClick={(e) => {
                    e.stopPropagation()
                    voice.joinChannel(nextEvent.channelId!, nextEvent.title)
                  }}
                >
                  Войти
                </button>
              )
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

      {settingsModal}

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
                void nav(`/messages/${person.id}`)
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
              {/* Тумблер области поиска — в углу поля, один клик: «Глобально» ↔ «Свои».
                  По умолчанию глобальный, как на десктопе. */}
              <button
                type="button"
                className="m-search-scope-toggle"
                onClick={() => setScope((s) => (s === 'global' ? 'mine' : 'global'))}
                title={scope === 'global' ? 'Сейчас: весь сервер. Нажмите — искать среди своих' : 'Сейчас: среди своих. Нажмите — искать на всём сервере'}
                aria-label={scope === 'global' ? 'Область поиска: глобально' : 'Область поиска: свои'}
              >
                <Icon name={scope === 'global' ? 'globe' : 'friends'} size={14} />
                <span>{scope === 'global' ? 'Глобально' : 'Свои'}</span>
              </button>
            </div>

            {!sq ? (
              <div className="m-search-hint">
                {scope === 'mine' ? 'Друзья, диалоги, сообщества и посты — среди своих' : 'Люди и открытые сообщества всего сервера'}
              </div>
            ) : error ? (
              <div className="m-search-hint">
                {error}
                <button type="button" className="search-retry" onClick={retry}>Повторить</button>
              </div>
            ) : !hasHits ? (
              <div className="m-search-hint">
                Ничего не найдено по «{searchQ.trim()}»
                {scope === 'global' && <span className="m-search-hint-sub">Закрытые сообщества ищутся только по коду приглашения</span>}
              </div>
            ) : (
              <div className="nt-list">
                {scope === 'mine' && (
                  <>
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
                                <ConversationPreview convo={c} />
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
                          <Icon name="chat" size={14} /> Текстовые каналы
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
                  </>
                )}
                {scope === 'global' && (
                  <>
                    {globalUsers.length > 0 && (
                      <>
                        <div className="nt-group-title">
                          <Icon name="friends" size={14} /> Люди
                        </div>
                        {globalUsers.map((u) => (
                          <button className="nt-item nt-item-btn" key={u.id} onClick={() => openUserProfile(u)}>
                            <Avatar name={nameOf(u)} url={u.avatarUrl} size={40} />
                            <div className="nt-item-body">
                              <div className="nt-item-name">{nameOf(u)}</div>
                              <div className="nt-item-sub">@{u.username}</div>
                            </div>
                          </button>
                        ))}
                      </>
                    )}
                    {globalServers.length > 0 && (
                      <>
                        <div className="nt-group-title">
                          <Icon name="communities" size={14} /> Сообщества
                        </div>
                        {globalServers.map((s) => (
                          <button className="nt-item nt-item-btn" key={s.id} onClick={() => setJoinTarget(s)}>
                            <Avatar name={s.name} url={s.avatarUrl} size={40} />
                            <div className="nt-item-body">
                              <div className="nt-item-name">{s.name}</div>
                              <div className="nt-item-sub">
                                {s.memberCount > 0 ? `${s.memberCount} ${plural(s.memberCount, 'участник', 'участника', 'участников')}` : 'открытое сообщество'}
                              </div>
                            </div>
                          </button>
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {joinTarget && <CommunityJoinModal community={joinTarget} onClose={() => setJoinTarget(null)} />}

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
                      voice.voiceChannelId === ev.channelId ? (
                        <span className="m-today-here">Вы здесь</span>
                      ) : (
                        <button
                          className="m-today-join"
                          onClick={() => {
                            voice.joinChannel(ev.channelId!, ev.title)
                            setCalOpen(false)
                          }}
                        >
                          Войти
                        </button>
                      )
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

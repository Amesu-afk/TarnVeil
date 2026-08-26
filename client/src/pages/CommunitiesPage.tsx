import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import { ProfileAvatar } from '../components/ui/UserProfile'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { avatarColor, cx } from '../lib/ui'
import { api, fileUrl } from '../lib/net/api'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Community } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../hooks/useIsMobile'
import MobileCommunities from './mobile/MobileCommunities'
import './communities.css'
import { plural } from '../lib/format'

type Tab = 'all' | 'managed'

interface CommunityDiscussionPreview {
  id: string
  title: string
  pinned?: boolean
}

function DesktopCommunities() {
  const nav = useNavigate()
  const { token, user } = useAppCtx()
  const meId = user.id
  const data = useAppData()
  const voice = useVoiceCtx()
  const { servers, nameOf, unreadByServer } = data

  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createMsg, setCreateMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [joinCode, setJoinCode] = useState('')
  const [joinMsg, setJoinMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [discussionPreviews, setDiscussionPreviews] = useState<Record<string, CommunityDiscussionPreview[]>>({})

  const managedCount = servers.filter((s) => s.ownerId === meId).length
  const serverIdsKey = servers.map((server) => server.id).sort().join(',')
  const query = q.trim().toLowerCase()
  let shown = servers.filter((s) => !query || s.name.toLowerCase().includes(query))
  if (tab === 'managed') shown = shown.filter((s) => s.ownerId === meId)
  const counts: Record<Tab, number> = { all: servers.length, managed: managedCount }

  useEffect(() => {
    let cancelled = false
    const currentServers = servers
    if (currentServers.length === 0) {
      setDiscussionPreviews({})
      return
    }

    void Promise.all(
      currentServers.map(async (server) => {
        try {
          const result = await api.listDiscussions(server.id, token) as {
            discussions?: CommunityDiscussionPreview[]
          }
          return [server.id, Array.isArray(result.discussions) ? result.discussions : []] as const
        } catch {
          return [server.id, []] as const
        }
      }),
    ).then((entries) => {
      if (!cancelled) setDiscussionPreviews(Object.fromEntries(entries))
    })

    return () => {
      cancelled = true
    }
    // Состав сообществ отслеживаем стабильной строкой id, чтобы обновление карточек
    // участников не перезапрашивало все обсуждения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverIdsKey, token])

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    const name = createName.trim()
    if (!name || busy) return
    setBusy(true)
    try {
      await api.createServer(name, token)
      data.reload()
      setCreateName('')
      setCreateMsg(null)
      setCreateOpen(false) // закрываем модалку — новое сообщество появится в списке после reload
    } catch (err) {
      setCreateMsg({ ok: false, text: err instanceof Error ? err.message : 'Не удалось создать' })
    } finally {
      setBusy(false)
    }
  }
  async function handleJoin(e: FormEvent) {
    e.preventDefault()
    const code = joinCode.trim()
    if (!code || busy) return
    setBusy(true)
    try {
      await api.joinByCode(code, token)
      data.reload()
      setJoinMsg({ ok: true, text: 'Вы вступили в сообщество ✓' })
      setJoinCode('')
    } catch (err) {
      setJoinMsg({ ok: false, text: err instanceof Error ? err.message : 'Неверный код' })
    } finally {
      setBusy(false)
    }
  }

  function openCommunityChannel(s: Community, channel: Community['channels'][number]) {
    if (channel.type === 'voice') {
      voice.joinChannel(channel.id, channel.name)
      void nav(`/communities/${s.id}/voice`)
      return
    }
    void nav(`/communities/${s.id}/discussions?channel=${encodeURIComponent(channel.id)}`)
  }

  function renderCard(s: Community) {
    const owner = s.ownerId === meId
    const unread = unreadByServer[s.id] || 0
    const channelCount = s.channels.length
    const themed = Boolean(s.bannerUrl)
    const bannerFit = s.bannerFit || 'contain'
    // Сервер уже скрывает приватные комнаты от пользователей без доступа.
    // Владельцу и модераторам возвращаются все комнаты — их здесь повторно не фильтруем.
    const visibleChannels = s.channels
    const channelPreview = visibleChannels.slice(0, 4)
    const discussions = discussionPreviews[s.id] || []
    const discussionPreview = discussions.slice(0, 3)
    const ownerMember = s.members.find((member) => member.id === s.ownerId)
    const channelSection = visibleChannels.some((channel) => channel.type !== 'voice')
      ? `/communities/${s.id}/discussions`
      : `/communities/${s.id}/voice`
    return (
      <div
        className={cx('cm-card', themed && 'themed')}
        key={s.id}
      >
        {themed ? (
          <div className="cm-card-cover" aria-hidden="true">
            <div
              className="cm-card-cover-backdrop"
              style={{ backgroundImage: `url(${fileUrl(s.bannerUrl!)})` }}
            />
            <img className={cx('cm-card-cover-image', `fit-${bannerFit}`)} src={fileUrl(s.bannerUrl!)} alt="" />
          </div>
        ) : (
          <div className="cm-accent" style={{ background: avatarColor(s.name) }} />
        )}
        <div className="cm-card-row">
          <Avatar name={s.name} url={s.avatarUrl} size={56} />
          <div className="cm-card-info">
            <div className="cm-card-name">
              {s.name}
              {owner && <span className="cm-badge">управляю</span>}
              {unread > 0 && (
                <span className="cm-unread" title="Новое в обсуждениях">
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </div>
            <div className="cm-card-sub">
              {s.members.length} {plural(s.members.length, 'участник', 'участника', 'участников')} · {channelCount}{' '}
              {plural(channelCount, 'канал', 'канала', 'каналов')}
            </div>
            <div className="cm-card-avatars">
              {s.members.slice(0, 5).map((m) => (
                <ProfileAvatar key={m.id} user={m} size={26} className="cm-mini" />
              ))}
              {s.members.length > 5 && <span className="cm-more">+{s.members.length - 5}</span>}
            </div>
          </div>
          <button className="cm-open" onClick={() => nav(`/communities/${s.id}`)}>
            Открыть
          </button>
        </div>
        <div className="cm-card-reveal">
          <div className="cm-card-reveal-clip">
            <div className="cm-card-reveal-content">
              <div className="cm-card-reveal-copy">
                <span>Коротко о сообществе</span>
                <p>{s.description?.trim() || 'Пространство для общения, обсуждений и совместных активностей.'}</p>
              </div>
              <div className="cm-card-reveal-facts">
                <button
                  type="button"
                  onClick={() => nav(`/communities/${s.id}/members`)}
                  title="Открыть список участников"
                >
                  <Icon name="friends" size={15} />
                  <b>{s.members.length}</b> {plural(s.members.length, 'участник', 'участника', 'участников')}
                </button>
                <button
                  type="button"
                  onClick={() => nav(channelSection)}
                  title="Открыть комнаты сообщества"
                >
                  <Icon name="chat" size={15} />
                  <b>{channelCount}</b> {plural(channelCount, 'комната', 'комнаты', 'комнат')}
                </button>
                {discussions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => nav(`/communities/${s.id}/discussions`)}
                    title="Открыть обсуждения сообщества"
                  >
                    <Icon name="message-plus" size={15} />
                    <b>{discussions.length}</b>{' '}
                    {plural(discussions.length, 'обсуждение', 'обсуждения', 'обсуждений')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => nav(owner ? `/communities/${s.id}?settings=general` : `/communities/${s.id}/members`)}
                  title={owner ? 'Открыть настройки сообщества' : 'Показать участников сообщества'}
                >
                  <Icon name="shield" size={15} />
                  {owner ? 'Вы управляете' : ownerMember ? `Владелец: ${nameOf(ownerMember)}` : 'Владелец сообщества'}
                </button>
              </div>
              {(channelPreview.length > 0 || discussionPreview.length > 0) && (
                <div className="cm-card-channel-preview">
                  {channelPreview.map((channel) => {
                    const isVoice = channel.type === 'voice'
                    return (
                      <button
                        type="button"
                        className={cx('cm-card-channel', isVoice ? 'voice' : 'text')}
                        key={channel.id}
                        onClick={() => openCommunityChannel(s, channel)}
                        title={isVoice ? `Войти в голосовую комнату «${channel.name}»` : `Открыть обычную комнату «${channel.name}»`}
                      >
                        <Icon name={isVoice ? 'headphones' : 'chat'} size={14} />
                        <span>{channel.name}</span>
                        <small>{isVoice ? 'Голосовая' : 'Текстовая'}</small>
                        {channel.isPrivate && <Icon name="lock" size={12} className="cm-card-channel-lock" />}
                      </button>
                    )
                  })}
                  {visibleChannels.length > channelPreview.length && (
                    <button
                      type="button"
                      className="cm-card-channel more"
                      onClick={() => nav(channelSection)}
                      title="Показать остальные комнаты"
                    >
                      +{visibleChannels.length - channelPreview.length}
                    </button>
                  )}
                  {discussionPreview.map((discussion) => (
                    <button
                      type="button"
                      className="cm-card-channel discussion"
                      key={discussion.id}
                      onClick={() => nav(`/communities/${s.id}/discussions/${discussion.id}`)}
                      title={`Открыть обсуждение «${discussion.title}»`}
                    >
                      <Icon name={discussion.pinned ? 'pin' : 'message-plus'} size={14} />
                      <span>{discussion.title}</span>
                      <small>Обсуждение</small>
                    </button>
                  ))}
                  {discussions.length > discussionPreview.length && (
                    <button
                      type="button"
                      className="cm-card-channel more discussion-more"
                      onClick={() => nav(`/communities/${s.id}/discussions`)}
                      title="Показать остальные обсуждения"
                    >
                      +{discussions.length - discussionPreview.length} тем
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const sidebar = (
    <div className="cm-side">
      <div className="cm-side-title">Сообщества</div>
      <nav className="cm-filters">
        {([['all', 'Все'], ['managed', 'Управляю']] as [Tab, string][]).map(([key, label]) => (
          <button key={key} className={cx('cm-filter', tab === key && 'active')} onClick={() => setTab(key)}>
            <Icon name={key === 'managed' ? 'shield' : 'communities'} size={18} />
            <span className="cm-filter-label">{label}</span>
            <span className="cm-filter-count">{counts[key]}</span>
          </button>
        ))}
      </nav>
    </div>
  )

  const right = (
    <div>
      <div className="cm-rp-title">Создать или вступить</div>
      <div className="cm-rp-card">
        <div className="cm-rp-head">Новое сообщество</div>
        <p className="cm-rp-text">Своё пространство для общения и обсуждений.</p>
        <button
          className="cm-rp-btn primary"
          onClick={() => {
            setCreateMsg(null)
            setCreateOpen(true)
          }}
        >
          <Icon name="community-plus" size={18} /> Создать сообщество
        </button>
      </div>
      <div className="cm-rp-card">
        <div className="cm-rp-head">Есть код приглашения?</div>
        <form onSubmit={handleJoin}>
          <input
            className="cm-rp-input"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
            placeholder="Введите код"
          />
          <button type="submit" className="cm-rp-btn" disabled={busy}>
            <Icon name="link" size={18} /> Присоединиться
          </button>
        </form>
        {joinMsg && <div className={cx('cm-msg', joinMsg.ok ? 'ok' : 'err')}>{joinMsg.text}</div>}
      </div>
    </div>
  )

  return (
    <>
      <PageShell sidebar={sidebar} right={right}>
        <div className="cm-list-head">
          <h1>Мои сообщества</h1>
          <p>Выберите сообщество, чтобы открыть его разделы</p>
        </div>
        <div className="cm-search">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти сообщество" />
        </div>
        <div className="cm-cards">
          {shown.length ? (
            shown.map(renderCard)
          ) : (
            <div className="cm-empty">
              {query ? 'Ничего не найдено' : 'У вас пока нет сообществ. Создайте своё или вступите по коду — справа.'}
            </div>
          )}
        </div>
      </PageShell>

      {createOpen && (
        <Modal title="Создать сообщество" onClose={() => setCreateOpen(false)}>
          <form className="cm-form" onSubmit={handleCreate}>
            <label>Название</label>
            <input
              autoFocus
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="Например, Игровая компания"
            />
            {createMsg && <div className={cx('cm-msg', createMsg.ok ? 'ok' : 'err')}>{createMsg.text}</div>}
            <button type="submit" className="cm-rp-btn primary cm-form-submit" disabled={busy}>
              <Icon name="community-plus" size={16} /> Создать
            </button>
          </form>
        </Modal>
      )}
    </>
  )
}

// На узких экранах — отдельный мобильный экран, иначе десктопный.
export default function CommunitiesPage() {
  const isMobile = useIsMobile()
  return isMobile ? <MobileCommunities /> : <DesktopCommunities />
}

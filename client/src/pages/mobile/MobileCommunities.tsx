import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import { ProfileAvatar } from '../../components/ui/UserProfile'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import { cx } from '../../lib/ui'
import { api, fileUrl } from '../../lib/net/api'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import './mobile-ui.css'
import './communities.mobile.css'
import { plural } from '../../lib/format'

type Tab = 'all' | 'favorites' | 'managed'

// Мобильный экран «Сообщества» (список). Данные и действия общие с десктопом.
export default function MobileCommunities() {
  const nav = useNavigate()
  const { token, user } = useAppCtx()
  const meId = user.id
  const data = useAppData()
  const { servers, favorites, toggleFavorite, unreadByServer } = data

  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createMsg, setCreateMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [joinCode, setJoinCode] = useState('')
  const [joinMsg, setJoinMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [discCounts, setDiscCounts] = useState<Record<string, number>>({})

  // Счётчики обсуждений по сообществам одним запросом (раньше — список тем
  // на каждое сообщество). Ключ стабильный по составу, а не по ссылке на массив.
  const serverIdsKey = JSON.stringify(servers.map((s) => s.id))
  useEffect(() => {
    if (JSON.parse(serverIdsKey).length === 0) {
      setDiscCounts({})
      return
    }
    let cancelled = false
    void api
      .recentDiscussions(token, 1)
      .then((d) => {
        if (!cancelled) setDiscCounts((d.counts || {}) as Record<string, number>)
      })
      .catch(() => {
        // Сбой не стирает уже показанное.
      })
    return () => {
      cancelled = true
    }
  }, [serverIdsKey, token])

  const totalMembers = servers.reduce((sum, s) => sum + (s.memberCount ?? s.members.length), 0)
  const query = q.trim().toLowerCase()
  let shown = servers.filter((s) => !query || s.name.toLowerCase().includes(query))
  if (tab === 'managed') shown = shown.filter((s) => s.ownerId === meId)
  else if (tab === 'favorites') shown = shown.filter((s) => favorites.has(s.id))

  const FILTERS: [Tab, string][] = [
    ['all', 'Все'],
    ['favorites', 'Избранные'],
    ['managed', 'Управляю'],
  ]
  const counts: Record<Tab, number> = {
    all: servers.length,
    favorites: servers.filter((s) => favorites.has(s.id)).length,
    managed: servers.filter((s) => s.ownerId === meId).length,
  }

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
      setCreateOpen(false) // закрываем — новое сообщество появится в списке после reload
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
      setJoinCode('')
      setJoinMsg(null)
      setCreateOpen(false) // закрываем — сообщество появится в списке после reload
    } catch (err) {
      setJoinMsg({ ok: false, text: err instanceof Error ? err.message : 'Неверный код' })
    } finally {
      setBusy(false)
    }
  }
  function openCreate() {
    setCreateMsg(null)
    setJoinMsg(null)
    setCreateName('')
    setJoinCode('')
    setCreateOpen(true)
  }

  function communityRow(s: Community) {
    const owner = s.ownerId === meId
    const fav = favorites.has(s.id)
    const disc = discCounts[s.id] || 0
    const unread = unreadByServer[s.id] || 0
    const themed = Boolean(s.bannerUrl)
    const bannerFit = s.bannerFit || 'contain'
    return (
      <div className={cx('mc-card', themed && 'themed')} key={s.id}>
        <div
          className="mc-main"
          role="button"
          tabIndex={0}
          onClick={() => nav(`/communities/${s.id}`)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              void nav(`/communities/${s.id}`)
            }
          }}
        >
          {themed && (
            <div className="mc-cover" aria-hidden="true">
              <div
                className="mc-cover-backdrop"
                style={{ backgroundImage: `url(${fileUrl(s.bannerUrl!)})` }}
              />
              <img className={cx('mc-cover-image', `fit-${bannerFit}`)} src={fileUrl(s.bannerUrl!)} alt="" />
            </div>
          )}
          <div className="mc-content">
            <div className="mc-top">
              <div className="mc-avatar-frame">
                <Avatar name={s.name} url={s.avatarUrl} size={44} />
              </div>
              <div className="mc-info">
                <div className="mc-name">
                  <span className="mc-name-text" title={s.name} data-i18n-skip>{s.name}</span>
                  {owner && <span className="mc-badge">управляю</span>}
                  {unread > 0 && (
                    <span className="cm-unread" title="Новое в текстовых каналах">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </div>
                <div className="mc-meta">
                  {s.memberCount ?? s.members.length}{' '}
                  {plural(s.memberCount ?? s.members.length, 'участник', 'участника', 'участников')}
                  {disc > 0 && ` · ${disc} ${plural(disc, 'текстовый канал', 'текстовых канала', 'текстовых каналов')}`}
                </div>
              </div>
            </div>
            <div className="mc-avatars">
              {s.members.slice(0, 5).map((m) => (
                <ProfileAvatar key={m.id} user={m} size={24} className="mc-mini" />
              ))}
              {s.members.length > 5 && <span className="mc-more">+{s.members.length - 5}</span>}
            </div>
          </div>
        </div>
        <button
          className={cx('mc-star', fav && 'on')}
          aria-label={fav ? 'Убрать из избранного' : 'В избранное'}
          onClick={() => toggleFavorite(s.id)}
        >
          <Icon name="star" size={18} />
        </button>
      </div>
    )
  }

  const headerActions = (
    <button className="mc-create-btn" onClick={openCreate}>
      <Icon name="community-plus" size={16} /> Создать
    </button>
  )

  return (
    <div className="m-screen mc-screen">
      <MobileHeader
        title="Сообщества"
        subtitle={`${servers.length} ${plural(servers.length, 'сообщество', 'сообщества', 'сообществ')} · ${totalMembers} ${plural(totalMembers, 'участник', 'участника', 'участников')}`}
        actions={headerActions}
      />

      <div className="mc-search">
        <Icon name="search" size={18} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск сообществ" />
      </div>

      <div className="m-chips">
        {FILTERS.map(([key, label]) => (
          <button key={key} className={cx('m-chip', tab === key && 'active')} onClick={() => setTab(key)}>
            {label}
            {counts[key] > 0 && <span className="m-chip-count">{counts[key]}</span>}
          </button>
        ))}
      </div>

      <div className="m-sec-head">
        <h2>Мои сообщества</h2>
      </div>
      {shown.length ? (
        <div className="mc-list">{shown.map(communityRow)}</div>
      ) : (
        <div className="m-empty">
          {query ? 'Ничего не найдено' : 'У вас пока нет сообществ — создайте своё или вступите по коду'}
        </div>
      )}

      {createOpen && (
        <Modal title="Создать или вступить" onClose={() => setCreateOpen(false)}>
          <form className="mc-form" onSubmit={handleCreate}>
            <label>Новое сообщество</label>
            <input
              autoFocus
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="Например, Игровая компания"
            />
            {createMsg && <div className={cx('mc-msg', createMsg.ok ? 'ok' : 'err')}>{createMsg.text}</div>}
            <button type="submit" className="mc-form-submit" disabled={busy}>
              <Icon name="community-plus" size={16} /> Создать
            </button>
          </form>
          <div className="mc-form-divider">или</div>
          <form className="mc-form" onSubmit={handleJoin}>
            <label>Код приглашения</label>
            <input value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="Введите код" />
            {joinMsg && <div className={cx('mc-msg', joinMsg.ok ? 'ok' : 'err')}>{joinMsg.text}</div>}
            <button type="submit" className="mc-form-submit ghost" disabled={busy}>
              <Icon name="link" size={16} /> Присоединиться
            </button>
          </form>
        </Modal>
      )}
    </div>
  )
}

import { useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useLocation } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import Modal from '../components/ui/Modal'
import EmptyState from '../components/ui/EmptyState'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { sortFriendsPinnedFirst } from '../lib/friendSort'
import { confirmRemoveFriend } from '../lib/relationshipPrompts'
import { useAppData, type FriendActionResult, type FriendRequest, type PersonUser, useLastSeenLabel } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../hooks/useIsMobile'
import MobileFriends from './mobile/MobileFriends'
import './friends.css'

type Tab = 'all' | 'online' | 'favorites' | 'requests'

const FILTERS: { key: Tab; label: string; icon: string }[] = [
  { key: 'all', label: 'Все друзья', icon: 'friends' },
  { key: 'online', label: 'В сети', icon: 'friends' },
  { key: 'favorites', label: 'Закреплённые', icon: 'star' },
  { key: 'requests', label: 'Заявки', icon: 'user-plus' },
]

const TAB_TITLE: Record<Exclude<Tab, 'requests'>, string> = {
  all: 'Все друзья',
  online: 'В сети',
  favorites: 'Закреплённые',
}

function isFriendsTab(v: unknown): v is Tab {
  return v === 'all' || v === 'online' || v === 'favorites' || v === 'requests'
}

function DesktopFriends() {
  const data = useAppData()
  const lastSeenLabel = useLastSeenLabel()
  const voice = useVoiceCtx()
  const nav = useNavigate()
  const location = useLocation()
  const { friends, incoming, outgoing, favorites, online, nameOf } = data

  const [tab, setTab] = useState<Tab>(() => {
    const state = location.state as { tab?: unknown } | null
    return isFriendsTab(state?.tab) ? state.tab : 'all'
  })
  const [q, setQ] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [profile, setProfile] = useState<PersonUser | null>(null)
  const [moreFor, setMoreFor] = useState<string | null>(null)
  const [morePosition, setMorePosition] = useState({ left: 0, top: 0 })
  const moreTrigger = useRef<HTMLButtonElement | null>(null)
  // Действия с заявками/друзьями: busy на строку и видимая ошибка вместо молчания.
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')

  const query = q.trim().toLowerCase()
  const match = (f: PersonUser) => !query || nameOf(f).toLowerCase().includes(query)

  const allFriends = sortFriendsPinnedFirst(friends.filter(match), favorites, nameOf)
  const onlineFriends = allFriends.filter((f) => online.has(f.id))
  const favFriends = allFriends.filter((f) => favorites.has(f.id))
  const list = tab === 'online' ? onlineFriends : tab === 'favorites' ? favFriends : allFriends

  const counts: Record<Tab, number> = {
    all: friends.length,
    online: friends.filter((f) => online.has(f.id)).length,
    favorites: friends.filter((f) => favorites.has(f.id)).length,
    requests: incoming.length,
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault()
    if (!addName.trim()) return
    const r = await data.addFriend(addName)
    setAddMsg({ ok: r.ok, text: r.message })
    if (r.ok) setAddName('')
  }
  async function runAction(id: string, action: () => Promise<FriendActionResult>) {
    if (actionBusy) return
    setActionBusy(id)
    setActionError('')
    const result = await action()
    setActionBusy(null)
    if (!result.ok) setActionError(result.message ?? 'Не удалось выполнить действие')
    return result.ok
  }
  async function handleRemove(f: PersonUser) {
    if (!(await confirmRemoveFriend(nameOf(f)))) return
    if (await runAction(f.id, () => data.removeFriend(f.id))) setProfile(null)
  }
  function openChat(f: PersonUser) {
    void nav(`/messages/${f.id}`)
  }
  function openAdd() {
    setAddMsg(null)
    setAddName('')
    setAddOpen(true)
  }

  // --- рендер-хелперы ---
  function renderFriendActions(f: PersonUser, instanceKey: string) {
    const pinned = favorites.has(f.id)
    const menuOpen = moreFor === instanceKey

    return (
      <div className="fr-row-actions">
        <button type="button" className="fr-icon-btn fr-action-write" title="Написать" aria-label={`Написать ${nameOf(f)}`} onClick={() => openChat(f)}>
          <Icon name="chat" size={18} />
          <span>Написать</span>
        </button>
        <button type="button" className="fr-icon-btn fr-action-call" title="Позвонить" aria-label={`Позвонить ${nameOf(f)}`} onClick={() => voice.startCall(f)}>
          <Icon name="phone" size={18} />
        </button>
        <div className="fr-more-wrap">
          <button
            type="button"
            className={cx('fr-icon-btn', 'fr-action-more', menuOpen && 'active')}
            title="Ещё"
            aria-label={`Ещё действия с ${nameOf(f)}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              const width = Math.min(230, window.innerWidth - 24)
              moreTrigger.current = event.currentTarget
              setMorePosition({
                left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
                top: Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 184)),
              })
              setMoreFor((current) => (current === instanceKey ? null : instanceKey))
            }}
          >
            <Icon name="dots" size={18} />
          </button>
          {menuOpen && createPortal(
            <>
              <button type="button" className="fr-more-backdrop" aria-label="Закрыть меню" onClick={() => { setMoreFor(null); moreTrigger.current?.focus() }} />
              <div className="fr-more-menu fr-card-menu" style={morePosition} role="menu" aria-label={`Действия с ${nameOf(f)}`} onKeyDown={(event) => {
                if (event.key === 'Escape') { setMoreFor(null); moreTrigger.current?.focus() }
              }}>
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    setProfile(f)
                    setMoreFor(null)
                  }}
                >
                  <Icon name="friends" size={16} /> Открыть профиль
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    data.toggleFavorite(f.id)
                    setMoreFor(null)
                  }}
                >
                  <Icon name="star" size={16} className={pinned ? 'fr-menu-star-pinned' : undefined} /> {pinned ? 'Открепить' : 'Закрепить'}
                </button>
                <div className="fr-more-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    setMoreFor(null)
                    void handleRemove(f)
                  }}
                >
                  <Icon name="close" size={16} /> Удалить из друзей
                </button>
              </div>
            </>, document.body
          )}
        </div>
      </div>
    )
  }

  function renderCard(f: PersonUser, section: 'online' | 'list') {
    const on = online.has(f.id)
    const pinned = favorites.has(f.id)
    return (
      <div className="fr-card" role="listitem" key={f.id}>
        <button
          type="button"
          className="fr-card-top fr-open-profile"
          onClick={() => setProfile(f)}
          aria-label={`Открыть профиль ${nameOf(f)}`}
          title={on ? data.statusOf(f.id) || 'в сети' : lastSeenLabel(f.id, f.lastSeenAt)}
        >
          <Avatar name={nameOf(f)} url={f.avatarUrl} size={72} online={on} />
          <span className="fr-card-name" title={nameOf(f)}>
            <span data-i18n-skip>{nameOf(f)}</span>
            {pinned && <Icon name="star" size={13} className="fr-star" />}
          </span>
        </button>
        <div className="fr-card-actions">{renderFriendActions(f, `${section}:${f.id}`)}</div>
      </div>
    )
  }

  function renderRequest(r: FriendRequest, kind: 'in' | 'out') {
    return (
      <div className="fr-row" key={r.id}>
        <Avatar name={nameOf(r.user)} url={r.user.avatarUrl} size={40} />
        <div className="fr-row-info">
          <div className="fr-row-name">{nameOf(r.user)}</div>
          <div className="fr-row-status">{kind === 'in' ? 'Хочет добавить вас в друзья' : 'Заявка отправлена'}</div>
        </div>
        <div className="fr-row-actions">
          {kind === 'in' ? (
            <>
              <button className="fr-btn-ghost" disabled={actionBusy === r.id} onClick={() => void runAction(r.id, () => data.declineRequest(r.id))}>
                Отклонить
              </button>
              <button className="fr-btn-primary" disabled={actionBusy === r.id} onClick={() => void runAction(r.id, () => data.acceptRequest(r.id))}>
                <Icon name="check" size={16} /> Принять
              </button>
            </>
          ) : (
            <button className="fr-btn-ghost" disabled={actionBusy === r.id} onClick={() => void runAction(r.id, () => data.declineRequest(r.id))}>
              Отменить
            </button>
          )}
        </div>
      </div>
    )
  }

  function renderEmpty(text: string, withAdd: boolean) {
    return (
      <EmptyState
        className="fr-empty"
        icon="👋"
        title={text}
        action={withAdd ? (
          <button className="fr-btn-primary" onClick={openAdd}>
            <Icon name="user-plus" size={16} /> Добавить друга
          </button>
        ) : undefined}
      />
    )
  }

  function emptyText(): string {
    if (query) return 'Никого не нашлось'
    if (tab === 'favorites') return 'Пока нет закреплённых. Закрепляйте друзей звёздочкой.'
    if (tab === 'online') return 'Сейчас никого нет в сети'
    return 'Пока нет друзей. Добавьте кого-нибудь по логину.'
  }

  const sidebar = (
    <div className="fr-side">
      <div className="fr-side-title">Друзья</div>
      <nav className="fr-filters">
        {FILTERS.map((f) => (
          <button key={f.key} className={cx('fr-filter', tab === f.key && 'active')} onClick={() => setTab(f.key)}>
            {f.key === 'online' ? (
              <span className="fr-dot" />
            ) : (
              <Icon name={f.icon} size={18} className={f.key === 'favorites' ? 'fr-filter-star' : undefined} />
            )}
            <span className="fr-filter-label">{f.label}</span>
            <span className="fr-filter-count">{counts[f.key]}</span>
          </button>
        ))}
      </nav>
      <button className="fr-add-btn" onClick={openAdd}>
        <Icon name="user-plus" size={18} /> Добавить друга
      </button>
    </div>
  )

  const right = (
    <div>
      <div className="fr-rp-title">Активность друзей</div>
      <div className="fr-rp-card">
        <div className="fr-rp-head">
          <span className="fr-dot" /> Сейчас в сети — {counts.online}
        </div>
        {onlineFriends.length === 0 && <div className="fr-rp-empty">Сейчас никого нет в сети</div>}
        {onlineFriends.slice(0, 7).map((f) => (
          <div className="fr-rp-item" key={f.id}>
            <Avatar name={nameOf(f)} url={f.avatarUrl} size={34} online />
            <div className="fr-rp-item-info">
              <div className="fr-rp-item-name">
                <span>{nameOf(f)}</span>
                {favorites.has(f.id) && <Icon name="star" size={12} className="fr-star" />}
              </div>
              <div className="fr-rp-item-sub online">{data.statusOf(f.id) || 'в сети'}</div>
            </div>
          </div>
        ))}
        {counts.online > 7 && (
          <button className="fr-rp-link" onClick={() => setTab('online')}>
            Показать всех ›
          </button>
        )}
      </div>
      <div className="fr-rp-card">
        <div className="fr-rp-head">
          <Icon name="star" size={16} /> Закреплённые
        </div>
        <p className="fr-rp-text">Закрепляйте друзей звёздочкой, чтобы держать их выше остальных.</p>
        <button className="fr-rp-manage" onClick={() => setTab('favorites')}>
          <Icon name="sliders" size={16} /> Управление
        </button>
      </div>
    </div>
  )

  return (
    <>
      <PageShell sidebar={sidebar} right={right}>
        <div className="fr-head">
          <h1>Друзья</h1>
          <p>Контакты и заявки</p>
        </div>
        <div className="fr-search">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти друзей" />
        </div>
        {actionError && <div className="fr-error" role="alert">{actionError}</div>}

        {tab === 'requests' ? (
          <>
            <h2 className="fr-section">Входящие — {incoming.length}</h2>
            <div className="fr-rows">
              {incoming.length ? incoming.map((r) => renderRequest(r, 'in')) : renderEmpty('Нет входящих заявок', false)}
            </div>
            <h2 className="fr-section">Исходящие — {outgoing.length}</h2>
            <div className="fr-rows">
              {outgoing.length ? outgoing.map((r) => renderRequest(r, 'out')) : renderEmpty('Нет исходящих заявок', false)}
            </div>
          </>
        ) : (
          <>
            {tab === 'all' && onlineFriends.length > 0 && (
              <>
                <h2 className="fr-section">
                  <span className="fr-dot" /> Сейчас в сети — {onlineFriends.length}
                </h2>
                <div className="fr-cards" role="list" aria-label={TAB_TITLE.online}>{onlineFriends.map((f) => renderCard(f, 'online'))}</div>
              </>
            )}
            <h2 className="fr-section">
              {TAB_TITLE[tab]} — {list.length}
            </h2>
            {list.length ? (
              <div className="fr-cards" role="list" aria-label={TAB_TITLE[tab]}>{list.map((f) => renderCard(f, 'list'))}</div>
            ) : renderEmpty(emptyText(), tab === 'all' && !query)}
            {tab === 'all' && incoming.length > 0 && (
              <>
                <h2 className="fr-section">Заявки в друзья — {incoming.length}</h2>
                <div className="fr-rows">{incoming.map((r) => renderRequest(r, 'in'))}</div>
              </>
            )}
          </>
        )}
      </PageShell>

      {addOpen && (
        <Modal title="Добавить друга" onClose={() => setAddOpen(false)}>
          <form className="fr-form" onSubmit={handleAdd}>
            <label>Логин пользователя</label>
            <input autoFocus value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="например, alex" />
            {addMsg && <div className={cx('fr-add-msg', addMsg.ok ? 'ok' : 'err')}>{addMsg.text}</div>}
            <button type="submit" className="fr-btn-primary fr-form-submit">
              <Icon name="user-plus" size={16} /> Отправить заявку
            </button>
          </form>
        </Modal>
      )}

      {profile && (
        <Modal title="Профиль" onClose={() => setProfile(null)}>
          <div className="fr-profile">
            <ExpandableAvatar name={nameOf(profile)} url={profile.avatarUrl} size={72} online={online.has(profile.id)} />
            <div className="fr-profile-name">{nameOf(profile)}</div>
            <div className={cx('fr-profile-status', online.has(profile.id) && 'online')}>
              {online.has(profile.id) ? data.statusOf(profile.id) || 'в сети' : lastSeenLabel(profile.id, profile.lastSeenAt)}
            </div>
            <div className="fr-profile-actions">
              <button
                className="fr-btn-primary"
                onClick={() => {
                  const f = profile
                  setProfile(null)
                  openChat(f)
                }}
              >
                <Icon name="chat" size={16} /> Написать
              </button>
              <button
                className="fr-btn-primary"
                onClick={() => {
                  const f = profile
                  setProfile(null)
                  voice.startCall(f)
                }}
              >
                <Icon name="phone" size={16} /> Позвонить
              </button>
              <button
                className={cx('fr-btn-ghost', favorites.has(profile.id) && 'pinned')}
                onClick={() => data.toggleFavorite(profile.id)}
              >
                <Icon name="star" size={16} /> {favorites.has(profile.id) ? 'Открепить' : 'Закрепить'}
              </button>
              <button className="fr-btn-ghost" onClick={() => handleRemove(profile)}>
                Удалить из друзей
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

// На узких экранах — отдельный мобильный экран, иначе десктопный.
export default function FriendsPage() {
  const isMobile = useIsMobile()
  return isMobile ? <MobileFriends /> : <DesktopFriends />
}

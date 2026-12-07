import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import { cx } from '../../lib/ui'
import { sortFriendsPinnedFirst } from '../../lib/friendSort'
import { confirmRemoveFriend } from '../../lib/relationshipPrompts'
import { useAppData, type FriendActionResult, type FriendRequest, type PersonUser, useLastSeenLabel } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import './mobile-ui.css'
import './friends.mobile.css'

type FriendSection = 'all' | 'online' | 'favorites'
type SectionKey = FriendSection | 'requests'
const FRIEND_SECTIONS: { key: FriendSection; label: string }[] = [
  { key: 'all', label: 'Все друзья' },
  { key: 'online', label: 'В сети' },
  { key: 'favorites', label: 'Закреплённые' },
]

// Мобильный экран «Друзья». Данные и действия общие с десктопом.
export default function MobileFriends() {
  const data = useAppData()
  const lastSeenLabel = useLastSeenLabel()
  const voice = useVoiceCtx()
  const nav = useNavigate()
  const { friends, incoming, outgoing, favorites, online, nameOf, statusOf } = data

  const [expanded, setExpanded] = useState<Record<SectionKey, boolean>>({
    all: true,
    online: false,
    favorites: false,
    requests: false,
  })
  const [searchOpen, setSearchOpen] = useState(false)
  const [q, setQ] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [profile, setProfile] = useState<PersonUser | null>(null)
  // Действия с заявками/друзьями: busy на строку и видимая ошибка вместо молчания.
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')

  const query = q.trim().toLowerCase()
  const match = (f: PersonUser) => !query || nameOf(f).toLowerCase().includes(query)
  const allFriends = sortFriendsPinnedFirst(friends.filter(match), favorites, nameOf)
  const onlineFriends = allFriends.filter((f) => online.has(f.id))
  const favFriends = allFriends.filter((f) => favorites.has(f.id))
  const lists: Record<FriendSection, PersonUser[]> = { all: allFriends, online: onlineFriends, favorites: favFriends }

  const counts: Record<FriendSection, number> = {
    all: friends.length,
    online: friends.filter((f) => online.has(f.id)).length,
    favorites: friends.filter((f) => favorites.has(f.id)).length,
  }

  function emptyText(section: FriendSection) {
    if (query) return 'Никого не нашлось'
    if (section === 'favorites') return 'Пока нет закреплённых — закрепляйте друзей звёздочкой'
    if (section === 'online') return 'Сейчас никого нет в сети'
    return 'Пока нет друзей — добавьте кого-нибудь по логину'
  }

  function toggleSection(section: SectionKey) {
    setExpanded((current) => ({ ...current, [section]: !current[section] }))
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
  function openAdd() {
    setAddMsg(null)
    setAddName('')
    setAddOpen(true)
  }

  // В списке — аватар и ник. Все действия доступны по тапу в профиле.
  function friendItem(f: PersonUser) {
    const pinned = favorites.has(f.id)
    return (
      <button
        type="button"
        className="mf-person"
        key={f.id}
        onClick={() => setProfile(f)}
        aria-label={`Открыть профиль ${nameOf(f)}`}
        title={nameOf(f)}
      >
        <Avatar name={nameOf(f)} url={f.avatarUrl} size={44} online={online.has(f.id)} />
        <span className="mf-person-name">
          <span>{nameOf(f)}</span>
          {pinned && <Icon name="star" size={12} className="mf-star" />}
        </span>
      </button>
    )
  }

  function request(r: FriendRequest, kind: 'in' | 'out') {
    return (
      <div className="mf-req" key={r.id}>
        <button
          type="button"
          className="mf-req-head"
          onClick={() => setProfile(r.user)}
          aria-label={`Открыть профиль ${nameOf(r.user)}`}
        >
          <Avatar name={nameOf(r.user)} url={r.user.avatarUrl} size={44} />
          <div className="mf-req-info">
            <div className="mf-req-name">{nameOf(r.user)}</div>
            <div className="mf-req-status">
              {kind === 'in' ? 'Хотел(а) бы добавить вас в друзья' : 'Заявка отправлена'}
            </div>
          </div>
        </button>
        {kind === 'in' ? (
          <div className="mf-req-actions">
            <button className="mf-btn-ghost" disabled={actionBusy === r.id} onClick={() => void runAction(r.id, () => data.declineRequest(r.id))}>Отклонить</button>
            <button className="mf-btn-primary" disabled={actionBusy === r.id} onClick={() => void runAction(r.id, () => data.acceptRequest(r.id))}>Принять</button>
          </div>
        ) : (
          <div className="mf-req-actions">
            <button className="mf-btn-ghost" disabled={actionBusy === r.id} onClick={() => void runAction(r.id, () => data.declineRequest(r.id))}>Отменить</button>
          </div>
        )}
      </div>
    )
  }

  const headerActions = (
    <>
      <button
        className={cx('m-iconbtn', searchOpen && 'active')}
        aria-label="Поиск"
        onClick={() => { setSearchOpen((o) => !o); setQ('') }}
      >
        <Icon name="search" size={20} />
      </button>
      <button className="mf-add-btn" onClick={openAdd}>
        <Icon name="user-plus" size={16} /> Добавить
      </button>
    </>
  )

  return (
    <div className="m-screen mf-screen">
      <MobileHeader
        title="Друзья"
        subtitle={
          <>
            <span className="mf-sub-dot" />
            {counts.online} в сети
          </>
        }
        actions={headerActions}
      />

      {searchOpen && (
        <div className="mf-search">
          <Icon name="search" size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти друзей" />
        </div>
      )}

      {actionError && <div className="mf-error" role="alert">{actionError}</div>}

      <div className="mf-sections">
        {FRIEND_SECTIONS.map(({ key, label }) => (
          <section className="mf-section" key={key}>
            <h2>
              <button
                type="button"
                className="mf-section-toggle"
                id={`mf-section-${key}-heading`}
                aria-expanded={expanded[key]}
                aria-controls={`mf-section-${key}`}
                onClick={() => toggleSection(key)}
              >
                <span>{label}</span>
                <span className="mf-section-count">{lists[key].length}</span>
                <Icon name="chevron" size={17} />
              </button>
            </h2>
            <div
              className="mf-section-body"
              id={`mf-section-${key}`}
              role="region"
              aria-labelledby={`mf-section-${key}-heading`}
              hidden={!expanded[key]}
            >
              {lists[key].length ? (
                <div className="mf-grid">{lists[key].map(friendItem)}</div>
              ) : (
                <div className="m-empty">{emptyText(key)}</div>
              )}
            </div>
          </section>
        ))}
        <section className="mf-section">
          <h2>
            <button
              type="button"
              className="mf-section-toggle"
              id="mf-section-requests-heading"
              aria-expanded={expanded.requests}
              aria-controls="mf-section-requests"
              onClick={() => toggleSection('requests')}
            >
              <span>Заявки</span>
              <span className="mf-section-count">{incoming.length + outgoing.length}</span>
              <Icon name="chevron" size={17} />
            </button>
          </h2>
          <div
            className="mf-section-body"
            id="mf-section-requests"
            role="region"
            aria-labelledby="mf-section-requests-heading"
            hidden={!expanded.requests}
          >
            <div className="mf-request-group">
              <h3>Входящие <span>{incoming.length}</span></h3>
              {incoming.length ? <div className="mf-list">{incoming.map((r) => request(r, 'in'))}</div>
                : <div className="m-empty">Нет входящих заявок</div>}
            </div>
            <div className="mf-request-group">
              <h3>Исходящие <span>{outgoing.length}</span></h3>
              {outgoing.length ? <div className="mf-list">{outgoing.map((r) => request(r, 'out'))}</div>
                : <div className="m-empty">Нет исходящих заявок</div>}
            </div>
          </div>
        </section>
      </div>
      {addOpen && (
        <Modal title="Добавить друга" onClose={() => setAddOpen(false)}>
          <form className="mf-form" onSubmit={handleAdd}>
            <label>Логин пользователя</label>
            <input autoFocus value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="например, alex" />
            {addMsg && <div className={cx('mf-add-msg', addMsg.ok ? 'ok' : 'err')}>{addMsg.text}</div>}
            <button type="submit" className="mf-form-submit">
              <Icon name="user-plus" size={16} /> Отправить заявку
            </button>
          </form>
        </Modal>
      )}

      {profile && (
        <Modal title="Профиль" onClose={() => setProfile(null)}>
          <div className="mf-profile">
            <ExpandableAvatar name={nameOf(profile)} url={profile.avatarUrl} size={72} online={online.has(profile.id)} />
            <div className="mf-profile-name">{nameOf(profile)}</div>
            <div className={cx('mf-profile-status', online.has(profile.id) && 'online')}>
              {online.has(profile.id) ? statusOf(profile.id) || 'в сети' : lastSeenLabel(profile.id, profile.lastSeenAt)}
            </div>
            <div className="mf-profile-actions">
              <button
                className="mf-btn-primary"
                onClick={() => {
                  const f = profile
                  setProfile(null)
                  void nav(`/messages/${f.id}`)
                }}
              >
                <Icon name="chat" size={16} /> Написать
              </button>
              <button
                className="mf-btn-primary"
                onClick={() => {
                  const f = profile
                  setProfile(null)
                  voice.startCall(f)
                }}
              >
                <Icon name="phone" size={16} /> Позвонить
              </button>
              {/* Закрепление и удаление доступны по тапу на аватар. */}
              <button
                className={cx('mf-btn-ghost', favorites.has(profile.id) && 'pinned')}
                onClick={() => data.toggleFavorite(profile.id)}
              >
                <Icon name="star" size={16} />{' '}
                {favorites.has(profile.id) ? 'Открепить' : 'Закрепить'}
              </button>
              <button className="mf-btn-ghost" onClick={() => handleRemove(profile)}>
                Удалить
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import MobileHeader from '../../shell/MobileHeader'
import { cx } from '../../lib/ui'
import { formatLastSeen } from '../../lib/format'
import { useAppData, type FriendRequest, type PersonUser } from '../../app/AppData'
import { useVoiceCtx } from '../../app/VoiceProvider'
import './mobile-ui.css'
import './friends.mobile.css'

type Tab = 'all' | 'online' | 'favorites' | 'requests'
const TILES: { key: Tab; label: string; icon: string }[] = [
  { key: 'all', label: 'Все друзья', icon: 'friends' },
  { key: 'online', label: 'В сети', icon: 'friends' },
  { key: 'favorites', label: 'Избранные', icon: 'star' },
  { key: 'requests', label: 'Заявки', icon: 'user-plus' },
]

// Мобильный экран «Друзья». Данные и действия общие с десктопом.
export default function MobileFriends() {
  const data = useAppData()
  const voice = useVoiceCtx()
  const nav = useNavigate()
  const { friends, incoming, outgoing, favorites, online, nameOf, statusOf } = data

  const [tab, setTab] = useState<Tab>('all')
  const [searchOpen, setSearchOpen] = useState(false)
  const [q, setQ] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [profile, setProfile] = useState<PersonUser | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)

  const query = q.trim().toLowerCase()
  const byName = (a: PersonUser, b: PersonUser) => nameOf(a).localeCompare(nameOf(b), 'ru')
  const match = (f: PersonUser) => !query || nameOf(f).toLowerCase().includes(query)
  const allFriends = friends.filter(match).sort(byName)
  const onlineFriends = allFriends.filter((f) => online.has(f.id))
  const favFriends = allFriends.filter((f) => favorites.has(f.id))
  const list = tab === 'online' ? onlineFriends : tab === 'favorites' ? favFriends : allFriends

  const counts: Record<Tab, number> = {
    all: friends.length,
    online: friends.filter((f) => online.has(f.id)).length,
    favorites: friends.filter((f) => favorites.has(f.id)).length,
    requests: incoming.length,
  }

  const emptyText = query
    ? 'Никого не нашлось'
    : tab === 'favorites'
      ? 'Пока нет избранных — отмечайте друзей звёздочкой'
      : tab === 'online'
        ? 'Сейчас никого нет в сети'
        : 'Пока нет друзей — добавьте кого-нибудь по логину'

  async function handleAdd(e: FormEvent) {
    e.preventDefault()
    if (!addName.trim()) return
    const r = await data.addFriend(addName)
    setAddMsg({ ok: r.ok, text: r.message })
    if (r.ok) setAddName('')
  }
  async function handleRemove(f: PersonUser) {
    if (!window.confirm(`Удалить ${nameOf(f)} из друзей?`)) return
    await data.removeFriend(f.id)
    setMenuFor(null)
    setProfile(null)
  }
  function openAdd() {
    setAddMsg(null)
    setAddName('')
    setAddOpen(true)
  }

  function onlineCard(f: PersonUser) {
    return (
      <div className="mf-oc" key={f.id}>
        <button
          type="button"
          className="mf-oc-avatar"
          onClick={() => setProfile(f)}
          aria-label={`Открыть профиль ${nameOf(f)}`}
        >
          <Avatar name={nameOf(f)} url={f.avatarUrl} size={48} online />
        </button>
        <div className="mf-oc-name">{nameOf(f)}</div>
        <div className="mf-oc-status">{statusOf(f.id) || 'в сети'}</div>
        <button className="mf-oc-chat" aria-label="Написать" onClick={() => nav(`/messages/${f.id}`)}>
          <Icon name="chat" size={16} />
        </button>
      </div>
    )
  }

  function row(f: PersonUser) {
    const on = online.has(f.id)
    const fav = favorites.has(f.id)
    return (
      <div className="mf-row" key={f.id}>
        <button className="mf-row-main" onClick={() => setProfile(f)}>
          <Avatar name={nameOf(f)} url={f.avatarUrl} size={44} online={on} />
          <div className="mf-row-info">
            <div className="mf-row-name">
              {nameOf(f)}
              {fav && <Icon name="star" size={12} className="mf-star" />}
            </div>
            <div className={cx('mf-row-status', on && 'online')}>
              {on ? statusOf(f.id) || 'в сети' : formatLastSeen(f.lastSeenAt)}
            </div>
          </div>
        </button>
        <button className="mf-ic" aria-label="Написать" onClick={() => nav(`/messages/${f.id}`)}>
          <Icon name="chat" size={18} />
        </button>
        <div className="mf-more">
          <button className="mf-ic" aria-label="Ещё" onClick={() => setMenuFor(menuFor === f.id ? null : f.id)}>
            <Icon name="dots" size={18} />
          </button>
          {menuFor === f.id && (
            <>
              <div className="mf-menu-backdrop" onClick={() => setMenuFor(null)} />
              <div className="mf-menu">
                <button onClick={() => { setProfile(f); setMenuFor(null) }}>
                  <Icon name="friends" size={16} /> Профиль
                </button>
                <button onClick={() => { voice.startCall(f); setMenuFor(null) }}>
                  <Icon name="phone" size={16} /> Позвонить
                </button>
                <button onClick={() => { data.toggleFavorite(f.id); setMenuFor(null) }}>
                  <Icon name="star" size={16} /> {fav ? 'Убрать из избранного' : 'В избранное'}
                </button>
                <button className="mf-menu-danger" onClick={() => handleRemove(f)}>
                  <Icon name="close" size={16} /> Удалить из друзей
                </button>
              </div>
            </>
          )}
        </div>
      </div>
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
            <div className="mf-row-name">{nameOf(r.user)}</div>
            <div className="mf-row-status">
              {kind === 'in' ? 'Хотел(а) бы добавить вас в друзья' : 'Заявка отправлена'}
            </div>
          </div>
        </button>
        {kind === 'in' ? (
          <div className="mf-req-actions">
            <button className="mf-btn-ghost" onClick={() => data.declineRequest(r.id)}>Отклонить</button>
            <button className="mf-btn-primary" onClick={() => data.acceptRequest(r.id)}>Принять</button>
          </div>
        ) : (
          <div className="mf-req-actions">
            <button className="mf-btn-ghost" onClick={() => data.declineRequest(r.id)}>Отменить</button>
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
    <div className="m-screen">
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

      <div className="mf-tiles">
        {TILES.map((t) => (
          <button key={t.key} className={cx('mf-tile', tab === t.key && 'active')} onClick={() => setTab(t.key)}>
            <span className="mf-tile-ic">
              {t.key === 'online' ? <span className="mf-tile-dot" /> : <Icon name={t.icon} size={18} />}
            </span>
            <span className="mf-tile-num">{counts[t.key]}</span>
            <span className="mf-tile-label">{t.label}</span>
          </button>
        ))}
      </div>

      {tab === 'requests' ? (
        <>
          <div className="m-sec-head">
            <h2>Входящие — {incoming.length}</h2>
          </div>
          {incoming.length ? (
            <div className="mf-list">{incoming.map((r) => request(r, 'in'))}</div>
          ) : (
            <div className="m-empty">Нет входящих заявок</div>
          )}
          <div className="m-sec-head">
            <h2>Исходящие — {outgoing.length}</h2>
          </div>
          {outgoing.length ? (
            <div className="mf-list">{outgoing.map((r) => request(r, 'out'))}</div>
          ) : (
            <div className="m-empty">Нет исходящих заявок</div>
          )}
        </>
      ) : (
        <>
          {tab === 'all' && onlineFriends.length > 0 && (
            <>
              <div className="m-sec-head">
                <h2>Сейчас в сети</h2>
                <span className="m-sec-link">{onlineFriends.length}</span>
              </div>
              <div className="mf-online">{onlineFriends.map(onlineCard)}</div>
            </>
          )}

          <div className="m-sec-head">
            <h2>{tab === 'online' ? 'В сети' : tab === 'favorites' ? 'Избранные' : 'Все друзья'}</h2>
            <span className="m-sec-link">{list.length}</span>
          </div>
          {list.length ? <div className="mf-list">{list.map(row)}</div> : <div className="m-empty">{emptyText}</div>}

          {tab === 'all' && (
            <div className="mf-note">
              <Icon name="shield" size={15} /> Переписка откроется во вкладке «Сообщения»
            </div>
          )}

          {tab === 'all' && incoming.length > 0 && (
            <>
              <div className="m-sec-head">
                <h2>Входящие заявки</h2>
                <span className="m-sec-link">{incoming.length}</span>
              </div>
              <div className="mf-list">{incoming.map((r) => request(r, 'in'))}</div>
            </>
          )}
        </>
      )}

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
              {online.has(profile.id) ? statusOf(profile.id) || 'в сети' : formatLastSeen(profile.lastSeenAt)}
            </div>
            <div className="mf-profile-actions">
              <button
                className="mf-btn-primary"
                onClick={() => {
                  const f = profile
                  setProfile(null)
                  nav(`/messages/${f.id}`)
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

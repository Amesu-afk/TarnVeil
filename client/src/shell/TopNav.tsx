import { useEffect, useRef, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import CreateMenu from './CreateMenu'
import { NotificationsList, useNotifCount } from './Notifications'

const NAV = [
  { to: '/', label: 'Главная', icon: 'home', end: true },
  { to: '/messages', label: 'Сообщения', icon: 'chat' },
  { to: '/friends', label: 'Друзья', icon: 'friends' },
  { to: '/communities', label: 'Сообщества', icon: 'communities' },
] as const

// Верхняя панель навигации — общая для всех экранов нового интерфейса.
export default function TopNav() {
  const { user, onLogout } = useAppCtx()
  const { statusOf, setStatus } = useAppData()
  const [createOpen, setCreateOpen] = useState(false)
  const createWrap = useRef<HTMLDivElement>(null)
  const [userOpen, setUserOpen] = useState(false)
  const [statusDraft, setStatusDraft] = useState('')
  const userWrap = useRef<HTMLDivElement>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const notifWrap = useRef<HTMLDivElement>(null)
  const notifCount = useNotifCount()

  // Закрытие меню «Создать» по клику вне него
  useEffect(() => {
    if (!createOpen) return
    function onDoc(e: MouseEvent) {
      if (createWrap.current && !createWrap.current.contains(e.target as Node)) setCreateOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [createOpen])

  // Закрытие меню пользователя по клику вне него
  useEffect(() => {
    if (!userOpen) return
    function onDoc(e: MouseEvent) {
      if (userWrap.current && !userWrap.current.contains(e.target as Node)) setUserOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [userOpen])

  // Закрытие панели уведомлений по клику вне неё
  useEffect(() => {
    if (!notifOpen) return
    function onDoc(e: MouseEvent) {
      if (notifWrap.current && !notifWrap.current.contains(e.target as Node)) setNotifOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [notifOpen])

  const name = user.displayName || user.username
  const myStatus = statusOf(user.id)

  function openUserMenu() {
    setStatusDraft(statusOf(user.id) || '')
    setUserOpen((v) => !v)
  }
  function saveStatus() {
    setStatus(statusDraft.trim())
    setUserOpen(false)
  }
  function clearStatus() {
    setStatus('')
    setStatusDraft('')
    setUserOpen(false)
  }

  return (
    <header className="topnav">
      <div className="topnav-logo" title="Voxgrid">
        <img src="/logo-ghost.svg" alt="Voxgrid" />
      </div>

      <nav className="topnav-nav">
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) => cx('nav-item', isActive && 'active')}
          >
            <Icon name={n.icon} />
            <span>{n.label}</span>
          </NavLink>
        ))}
      </nav>

      <div className="topnav-create" ref={createWrap}>
        <button className={cx('btn-create', createOpen && 'open')} onClick={() => setCreateOpen((v) => !v)}>
          <Icon name="plus" size={18} />
          <span>Создать</span>
        </button>
        {createOpen && <CreateMenu onClose={() => setCreateOpen(false)} />}
      </div>

      <div className="topnav-search">
        <Icon name="search" size={18} />
        <input placeholder="Поиск по сообщениям и людям" />
        <kbd>Ctrl K</kbd>
      </div>

      <div className="topnav-actions">
        <div className="topnav-notif" ref={notifWrap}>
          <button
            className={cx('icon-btn', notifCount > 0 && 'has-dot')}
            title="Уведомления"
            onClick={() => setNotifOpen((v) => !v)}
          >
            <Icon name="bell" />
          </button>
          {notifOpen && (
            <div className="notif-menu">
              <div className="notif-menu-head">
                <span>Уведомления</span>
                {notifCount > 0 && <span className="notif-menu-count">{notifCount}</span>}
              </div>
              <NotificationsList onClose={() => setNotifOpen(false)} />
            </div>
          )}
        </div>
        <div className="topnav-user" ref={userWrap}>
          <button className="user-chip" onClick={openUserMenu} title={name}>
            <Avatar name={name} url={user.avatarUrl} size={32} online />
            <span className="user-chip-name">{name}</span>
            <Icon name="chevron" size={16} className="user-chip-arrow" />
          </button>
          {userOpen && (
            <div className="user-menu">
              <div className="user-menu-head">
                <Avatar name={name} url={user.avatarUrl} size={40} online />
                <div className="user-menu-meta">
                  <div className="user-menu-name">{name}</div>
                  <div className="user-menu-cur">{myStatus || 'в сети'}</div>
                </div>
              </div>
              <div className="user-menu-label">Статус</div>
              <input
                className="user-menu-input"
                value={statusDraft}
                onChange={(e) => setStatusDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveStatus()
                }}
                placeholder="Чем занят?"
                maxLength={80}
              />
              <div className="user-menu-presets">
                {['🎮 Играю', '🎧 Слушаю музыку', '💻 Работаю', '😴 Отдыхаю'].map((p) => (
                  <button key={p} onClick={() => setStatusDraft(p)}>
                    {p}
                  </button>
                ))}
              </div>
              <div className="user-menu-row">
                <button className="user-menu-save" onClick={saveStatus}>
                  Сохранить
                </button>
                <button className="user-menu-clear" onClick={clearStatus}>
                  Очистить
                </button>
              </div>
              <button className="user-menu-logout" onClick={onLogout}>
                <Icon name="leave" size={16} /> Выйти
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}

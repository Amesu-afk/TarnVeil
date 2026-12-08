import { useEffect, useRef, useState } from 'react'
import { NavLink, useMatch, useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { useAppCtx } from '../app/AppContext'
import { useAppData } from '../app/AppData'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { ANDROID_APK_DOWNLOAD_URL, WINDOWS_SETUP_DOWNLOAD_URL } from '../lib/updateSource'
// Логотип импортом через сборщик, а не src="/logo-ghost.svg": абсолютный путь
// ломается в упакованном Electron (страница открыта с file://, корень — корень диска)
import logoUrl from '../assets/logo-ghost.svg'
import { copyText, cx } from '../lib/ui'
import CreateMenu from './CreateMenu'
import CreateFlows, { type CreateFlow } from './CreateFlows'
import ThemePicker from './ThemePicker'
import { useSettingsModal } from './SettingsModalProvider'
import GuestLogoutConfirm from '../components/GuestLogoutConfirm'
import { NotificationsList, useNotifCount } from './Notifications'
import { useQuickSearch, type SearchScope } from '../hooks/useQuickSearch'
import { useUserProfile } from '../components/ui/UserProfile'
import type { GlobalServerHit } from '../lib/net/api'
import CommunityJoinModal from '../components/search/CommunityJoinModal'
import LanguageSwitcher from '../i18n/LanguageSwitcher'
import { communityHubPath } from '../lib/communityNavigation'

// badge — что считаем на вкладке: 'dms' личка и группы, 'communities' новое в обсуждениях.
// Такой же значок давно есть в нижней навигации телефона (MobileNav); на десктопе
// его не было, и о пришедшем сообщении узнавали, только зайдя в раздел.
const NAV = [
  { to: '/', label: 'Главная', icon: 'home', end: true },
  { to: '/messages', label: 'Сообщения', icon: 'chat', badge: 'dms' },
  { to: '/friends', label: 'Друзья', icon: 'friends' },
  { to: '/communities', label: 'Сообщества', icon: 'communities', badge: 'communities' },
] as const

// Верхняя панель навигации — общая для всех экранов нового интерфейса.
export default function TopNav() {
  const { user, onLogout } = useAppCtx()
  const { statusOf, setStatus, nameOf, unreadDms, unreadSecretDms, unreadGroupDms, unreadByServer } = useAppData()
  const nav = useNavigate()
  const communityId = useMatch('/communities/:id/*')?.params.id
  const [createOpen, setCreateOpen] = useState(false)
  const [createFlow, setCreateFlow] = useState<CreateFlow | null>(null)
  const createWrap = useRef<HTMLDivElement>(null)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const downloadWrap = useRef<HTMLDivElement>(null)
  const [userOpen, setUserOpen] = useState(false)
  // Логин скрыт до первого нажатия — как в карточке чужого профиля. Раскрываем ПОСЛЕ
  // клика, в том числе когда копирование не удалось: иначе выделить его руками нечем.
  const [loginRevealed, setLoginRevealed] = useState(false)
  const [loginCopied, setLoginCopied] = useState(false)
  const [statusDraft, setStatusDraft] = useState('')
  const userWrap = useRef<HTMLDivElement>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const notifWrap = useRef<HTMLDivElement>(null)
  const { openSettings, settingsModal } = useSettingsModal()
  const [guestLogoutOpen, setGuestLogoutOpen] = useState(false)
  const notifCount = useNotifCount()
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchWrap = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  // Область поиска: «глобально» — весь сервер (по умолчанию), «свои» — друзья, диалоги,
  // свои сообщества и посты. Переключается тумблером в углу строки поиска.
  const [scope, setScope] = useState<SearchScope>('global')
  const { openUserProfile } = useUserProfile()
  // Карточка открытого сообщества из глобальной выдачи (превью + вступление в один клик)
  const [joinTarget, setJoinTarget] = useState<GlobalServerHit | null>(null)
  // Плейсхолдер теперь всегда короткий («Поиск»), прежняя адаптация под ширину
  // поля (≥1340px) не нужна — убрал вместе с matchMedia-слушателем.

  // Закрытие меню «Создать» по клику вне него
  useEffect(() => {
    if (!createOpen) return
    function onDoc(e: MouseEvent) {
      if (createWrap.current && !createWrap.current.contains(e.target as Node)) setCreateOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [createOpen])

  // Выбор сборки приложения закрывается кликом вне меню или клавишей Escape.
  useEffect(() => {
    if (!downloadOpen) return
    function onDoc(e: MouseEvent) {
      if (downloadWrap.current && !downloadWrap.current.contains(e.target as Node)) setDownloadOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setDownloadOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [downloadOpen])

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

  // Ctrl/⌘+K — фокус на поиск (как подсказывает kbd-хинт)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchInput.current?.focus()
        setSearchOpen(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // Закрытие выпадашки поиска по клику вне неё
  useEffect(() => {
    if (!searchOpen) return
    function onDoc(e: MouseEvent) {
      if (searchWrap.current && !searchWrap.current.contains(e.target as Node)) setSearchOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [searchOpen])

  // Люди/диалоги/сообщества — по уже загруженным данным; contentHits и глобальная выдача —
  // реальные запросы к серверу, см. useQuickSearch.
  const sq = search.trim().toLowerCase()
  const { peopleHits, convoHits, serverHits, contentHits, globalUsers, globalServers, hasHits, error, retry } = useQuickSearch(sq, scope)
  function goSearch(path: string) {
    setSearchOpen(false)
    setSearch('')
    void nav(path)
  }

  const name = user.displayName || user.username
  const myStatus = statusOf(user.id)
  // Сумма по всем диалогам: на вкладке важно «есть непрочитанное и сколько», а не в каком
  // именно чате — это видно уже внутри. Групповые считаем вместе с личными: вкладка одна.
  const unreadTotal =
    Object.values(unreadDms).reduce((sum, n) => sum + n, 0) +
    Object.values(unreadSecretDms).reduce((sum, n) => sum + n, 0) +
    Object.values(unreadGroupDms).reduce((sum, n) => sum + n, 0)
  const unreadCommunities = Object.values(unreadByServer).reduce((sum, n) => sum + n, 0)

  function openUserMenu() {
    setStatusDraft(statusOf(user.id) || '')
    // И раскрытый логин, и галочка «скопировано» — след ОДНОГО действия, а не состояние
    // аккаунта. Навбар не размонтируется вместе с меню, поэтому без сброса логин
    // оставался открытым для всех, кто заглянет в меню следующим, — хотя закрыли его
    // именно для того, чтобы он не висел на виду.
    setLoginRevealed(false)
    setLoginCopied(false)
    setUserOpen((v) => !v)
  }
  function saveStatus() {
    void setStatus(statusDraft.trim())
      .then(() => setUserOpen(false))
      .catch(() => {})
  }
  function clearStatus() {
    setStatusDraft('')
    void setStatus('')
      .then(() => setUserOpen(false))
      .catch(() => {})
  }

  return (
    <>
    <header className="topnav">
      <div className="topnav-logo" title="TarnVeil">
        <img src={logoUrl} alt="TarnVeil" />
      </div>

      <nav className="topnav-nav">
        {NAV.map((n) => {
          const badge = 'badge' in n ? n.badge : undefined
          const count = badge === 'dms' ? unreadTotal : badge === 'communities' ? unreadCommunities : 0
          return (
            <NavLink
              key={n.to}
              to={n.to === '/communities' && communityId ? communityHubPath(communityId) : n.to}
              end={'end' in n ? n.end : undefined}
              className={({ isActive }) => cx('nav-item', isActive && 'active')}
              aria-label={count > 0 ? `${n.label}: непрочитанных ${count}` : n.label}
            >
              <span className="nav-item-ic">
                <Icon name={n.icon} />
                {count > 0 && <span className="nav-item-badge">{count > 99 ? '99+' : count}</span>}
              </span>
              <span className="nav-item-label">{n.label}</span>
            </NavLink>
          )
        })}
      </nav>

      <div className="topnav-create" ref={createWrap}>
        <button className={cx('btn-create', createOpen && 'open')} onClick={() => setCreateOpen((v) => !v)} aria-label="Создать" aria-expanded={createOpen}>
          <Icon name="plus" size={18} />
          <span>Создать</span>
        </button>
        {createOpen && (
          <CreateMenu
            onClose={() => setCreateOpen(false)}
            onPick={(flow) => {
              setCreateOpen(false)
              setCreateFlow(flow)
            }}
          />
        )}
      </div>

      <div className="topnav-search" ref={searchWrap}>
        <Icon name="search" size={18} />
        <input
          ref={searchInput}
          aria-label="Поиск"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setSearchOpen(true)
          }}
          onFocus={() => setSearchOpen(true)}
          placeholder="Поиск"
        />
        {search && (
          <button
            className="topnav-search-x"
            onClick={() => {
              setSearch('')
              searchInput.current?.focus()
            }}
            aria-label="Очистить"
          >
            <Icon name="close" size={16} />
          </button>
        )}
        {/* Тумблер области поиска — в углу поля, один клик: «Глобально» ↔ «Свои».
            По умолчанию глобальный: поиск в первую очередь для чужих людей и сообществ,
            «свои» и так видны в списках слева. */}
        <button
          type="button"
          className="search-scope-toggle"
          onClick={() => setScope((s) => (s === 'global' ? 'mine' : 'global'))}
          title={scope === 'global' ? 'Сейчас: весь сервер. Нажмите — искать среди своих' : 'Сейчас: среди своих. Нажмите — искать на всём сервере'}
          aria-label={scope === 'global' ? 'Область поиска: глобально' : 'Область поиска: свои'}
        >
          <Icon name={scope === 'global' ? 'globe' : 'friends'} size={14} />
          <span>{scope === 'global' ? 'Глобально' : 'Свои'}</span>
        </button>

        {searchOpen && (
          <div className="search-menu">
            {!sq ? (
              <div className="search-empty">
                {scope === 'mine' ? 'Друзья, диалоги, сообщества и посты — среди своих' : 'Люди и открытые сообщества всего сервера'}
              </div>
            ) : error ? (
              <div className="search-empty">
                {error}
                <button type="button" className="search-retry" onClick={retry}>Повторить</button>
              </div>
            ) : !hasHits ? (
              <div className="search-empty">
                Ничего не найдено по «{search.trim()}»
                {scope === 'global' && <span className="search-empty-sub">Возможно, сообщество закрытое — его можно найти только по коду приглашения</span>}
              </div>
            ) : (
              <>
                {scope === 'mine' && (
                  <>
                    {peopleHits.length > 0 && (
                      <div className="search-group">
                        <div className="search-group-title">Люди</div>
                        {peopleHits.map((f) => (
                          <button className="search-item" key={f.id} onClick={() => goSearch(`/messages/${f.id}`)}>
                            <Avatar name={nameOf(f)} url={f.avatarUrl} size={30} />
                            <span>{nameOf(f)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {convoHits.length > 0 && (
                      <div className="search-group">
                        <div className="search-group-title">Диалоги</div>
                        {convoHits.map((c) => (
                          <button className="search-item" key={c.user.id} onClick={() => goSearch(`/messages/${c.user.id}`)}>
                            <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={30} />
                            <span>{nameOf(c.user)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {serverHits.length > 0 && (
                      <div className="search-group">
                        <div className="search-group-title">Сообщества</div>
                        {serverHits.map((s) => (
                          <button className="search-item" key={s.id} onClick={() => goSearch(communityHubPath(s.id))}>
                            <Avatar name={s.name} size={30} />
                            <span>{s.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {contentHits.length > 0 && (
                      <div className="search-group">
                        <div className="search-group-title">Текстовые каналы</div>
                        {contentHits.map((h) => (
                          <button
                            className="search-item"
                            key={`${h.kind}-${h.id}`}
                            onClick={() => goSearch(`/communities/${h.serverId}/discussions/${h.discussionId}`)}
                          >
                            <Avatar name={h.serverName} size={30} />
                            <span>{h.text}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {scope === 'global' && (
                  <>
                    {globalUsers.length > 0 && (
                      <div className="search-group">
                        <div className="search-group-title">Люди</div>
                        {globalUsers.map((u) => (
                          <button
                            className="search-item"
                            key={u.id}
                            onClick={() => {
                              // Карточка профиля поверх страницы — выпадашка под ней не нужна
                              setSearchOpen(false)
                              openUserProfile(u)
                            }}
                          >
                            <Avatar name={nameOf(u)} url={u.avatarUrl} size={30} />
                            <span className="search-item-name">{nameOf(u)}</span>
                            <small className="search-item-sub">@{u.username}</small>
                          </button>
                        ))}
                      </div>
                    )}
                    {globalServers.length > 0 && (
                      <div className="search-group">
                        <div className="search-group-title">Сообщества</div>
                        {globalServers.map((s) => (
                          <button
                            className="search-item"
                            key={s.id}
                            onClick={() => {
                              setSearchOpen(false)
                              setJoinTarget(s)
                            }}
                          >
                            <Avatar name={s.name} url={s.avatarUrl} size={30} />
                            <span className="search-item-name">{s.name}</span>
                            <small className="search-item-sub">{s.memberCount > 0 ? `${s.memberCount} уч.` : 'открытое'}</small>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <div className="topnav-actions">
        <LanguageSwitcher />
        {!Capacitor.isNativePlatform() && (
          <div className="topnav-download" ref={downloadWrap}>
            <button
              type="button"
              className={cx('icon-btn download', downloadOpen && 'active')}
              title="Скачать приложение"
              aria-label="Выбрать версию приложения"
              aria-haspopup="menu"
              aria-expanded={downloadOpen}
              onClick={() => {
                setDownloadOpen((open) => !open)
                setCreateOpen(false)
                setNotifOpen(false)
                setUserOpen(false)
              }}
            >
              <Icon name="download" />
            </button>
            {downloadOpen && (
              <div className="download-menu" role="menu" aria-label="Версии приложения">
                <div className="download-menu-title">Скачать TarnVeil</div>
                <a
                  className="download-menu-item"
                  href={ANDROID_APK_DOWNLOAD_URL}
                  role="menuitem"
                  onClick={() => setDownloadOpen(false)}
                >
                  <span className="download-menu-icon mobile"><Icon name="smartphone" size={20} /></span>
                  <span className="download-menu-copy">
                    <b>Мобильная версия</b>
                    <small>Android · APK</small>
                  </span>
                  <Icon name="download" size={17} />
                </a>
                <a
                  className="download-menu-item"
                  href={WINDOWS_SETUP_DOWNLOAD_URL}
                  role="menuitem"
                  onClick={() => setDownloadOpen(false)}
                >
                  <span className="download-menu-icon desktop"><Icon name="monitor" size={20} /></span>
                  <span className="download-menu-copy">
                    <b>Версия для компьютера</b>
                    <small>Windows · установщик</small>
                  </span>
                  <Icon name="download" size={17} />
                </a>
              </div>
            )}
          </div>
        )}
        <ThemePicker />
        <div className="topnav-notif" ref={notifWrap}>
          <button className="icon-btn" title="Уведомления" onClick={() => setNotifOpen((v) => !v)}>
            <Icon name="bell" />
            {notifCount > 0 && <span className="notif-badge">{notifCount > 99 ? '99+' : notifCount}</span>}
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
          <button className="user-chip" onClick={openUserMenu} title={name} aria-label="Открыть меню профиля" aria-expanded={userOpen}>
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
              {/* Логин — то, что отдают другу, чтобы он вас нашёл. Когда задано
                  отображаемое имя, самого логина в интерфейсе не видно нигде, кроме
                  настроек, поэтому он здесь: выделяется целиком, рядом кнопка. */}
              <div className={cx('user-menu-login', loginRevealed && 'revealed')}>
                {loginRevealed && <code>{user.username}</code>}
                <button
                  type="button"
                  title={loginCopied ? 'Логин скопирован' : 'Скопировать логин'}
                  aria-label={loginCopied ? 'Логин скопирован' : 'Скопировать логин'}
                  onClick={async () => {
                    const ok = await copyText(user.username)
                    setLoginRevealed(true)
                    setLoginCopied(ok)
                  }}
                >
                  <Icon name={loginCopied ? 'check' : 'copy'} size={15} />
                  {!loginRevealed && <span>Скопировать логин</span>}
                </button>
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
              <button
                className="user-menu-settings"
                onClick={() => {
                  setUserOpen(false)
                  openSettings()
                }}
              >
                <Icon name="gear" size={16} /> Настройки
              </button>
              {user.isAdmin && (
                <button
                  className="user-menu-settings"
                  onClick={() => {
                    setUserOpen(false)
                    void nav('/admin')
                  }}
                >
                  <Icon name="shield" size={16} /> Админ-панель
                </button>
              )}
              <button
                className="user-menu-logout"
                onClick={() => {
                  // У гостя нет пароля — выход теряет аккаунт навсегда, поэтому подтверждение
                  if (user.isGuest) {
                    setUserOpen(false)
                    setGuestLogoutOpen(true)
                  } else onLogout()
                }}
              >
                <Icon name="leave" size={16} /> Выйти
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
    {settingsModal}
    {guestLogoutOpen && <GuestLogoutConfirm onConfirm={onLogout} onClose={() => setGuestLogoutOpen(false)} />}
    <CreateFlows flow={createFlow} onClose={() => setCreateFlow(null)} />
    {joinTarget && <CommunityJoinModal community={joinTarget} onClose={() => setJoinTarget(null)} />}
    </>
  )
}

import { useState } from 'react'
import { NavLink, Outlet, useNavigate, useParams } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import { cx } from '../../lib/ui'
import { api } from '../../lib/api'
import { useAppCtx } from '../../app/AppContext'
import { useAppData } from '../../app/AppData'
import { useIsMobile } from '../../lib/useIsMobile'
import { plural } from '../../lib/format'
import './community.css'
import './community.mobile.css'

// Оболочка конкретного сообщества: левый сабнав (Обзор/Обсуждения/Голосовые/Участники)
// + область раздела (Outlet). Само сообщество прокидываем разделам через context Outlet'а.
export default function CommunityLayout() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const isMobile = useIsMobile()
  const { servers } = useAppData()
  const { token, user } = useAppCtx()
  const [menuOpen, setMenuOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [copied, setCopied] = useState(false)
  const community = servers.find((s) => s.id === id)

  if (!community) {
    return (
      <div className="cmu-missing">
        <div className="page-stub-badge">🤔</div>
        <h1>Сообщество не найдено</h1>
        <button style={{ color: 'var(--brand)', fontWeight: 600, marginTop: 12 }} onClick={() => nav('/communities')}>
          ← К списку сообществ
        </button>
      </div>
    )
  }

  const base = `/communities/${id}`
  const sections = [
    { to: base, label: 'Обзор', icon: 'home', end: true },
    { to: `${base}/discussions`, label: 'Обсуждения', icon: 'chat', end: false },
    { to: `${base}/voice`, label: 'Голосовые', icon: 'headphones', end: false },
    { to: `${base}/members`, label: 'Участники', icon: 'friends', end: false },
  ]

  const isOwner = community.ownerId === user.id
  // Удалять сообщество может владелец ИЛИ глобальный админ сервиса (сервер это уже разрешает).
  const canManageCommunity = isOwner || !!user.isAdmin
  async function invite() {
    setMenuOpen(false)
    setInviteOpen(true)
    setInviteCode('')
    setCopied(false)
    try {
      const r = await api.createInvite(community!.id, token)
      setInviteCode(r.code)
    } catch {
      setInviteCode('—')
    }
  }
  function copyCode() {
    navigator.clipboard?.writeText(inviteCode).then(() => setCopied(true)).catch(() => {})
  }
  async function deleteCommunity() {
    setMenuOpen(false)
    if (!window.confirm(`Удалить сообщество «${community!.name}»? Это навсегда.`)) return
    try {
      await api.deleteServer(community!.id, token)
      nav('/communities')
    } catch {
      /* игнор */
    }
  }

  if (isMobile) {
    return (
      <>
        <div className="cmm-layout">
          <header className="cmm-header">
            <button className="cmm-back" onClick={() => nav('/communities')} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
            <Avatar name={community.name} size={30} />
            <div className="cmm-srv-name">{community.name}</div>
            <div className="cmm-more-wrap">
              <button className="m-iconbtn" aria-label="Ещё" onClick={() => setMenuOpen((o) => !o)}>
                <Icon name="dots" size={20} />
              </button>
              {menuOpen && (
                <>
                  <div className="fr-menu-backdrop" onClick={() => setMenuOpen(false)} />
                  <div className="fr-menu">
                    <button onClick={invite}>
                      <Icon name="user-plus" size={16} /> Пригласить
                    </button>
                    {canManageCommunity && (
                      <button className="fr-menu-danger" onClick={deleteCommunity}>
                        <Icon name="close" size={16} /> Удалить сообщество
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </header>
          <nav className="cmm-tabs">
            {sections.map((s) => (
              <NavLink
                key={s.to}
                to={s.to}
                end={s.end}
                className={({ isActive }) => cx('cmm-tab', isActive && 'active')}
              >
                {s.label}
              </NavLink>
            ))}
          </nav>
          <div className="cmm-body">
            <Outlet context={community} />
          </div>
        </div>

        {inviteOpen && (
          <Modal title="Пригласить в сообщество" onClose={() => setInviteOpen(false)}>
            <p className="cmu-invite-text">Поделитесь кодом — по нему можно вступить во вкладке «Сообщества».</p>
            <div className="cmu-invite-code">
              <code>{inviteCode || 'генерируем…'}</code>
              <button className="cm-rp-btn primary" onClick={copyCode} disabled={!inviteCode}>
                {copied ? 'Скопировано ✓' : 'Копировать'}
              </button>
            </div>
          </Modal>
        )}
      </>
    )
  }

  return (
    <>
    <div className="cmu-layout">
      <aside className="cmu-nav">
        <button className="cmu-back" onClick={() => nav('/communities')}>
          <Icon name="chevron-right" size={16} className="cmu-back-ic" /> Все сообщества
        </button>
        <div className="cmu-srv">
          <Avatar name={community.name} size={44} />
          <div className="cmu-srv-meta">
            <div className="cmu-srv-name">{community.name}</div>
            <div className="cmu-srv-sub">
              {community.members.length} {plural(community.members.length, 'участник', 'участника', 'участников')}
            </div>
          </div>
          {canManageCommunity && (
            <div className="cmu-manage" style={{ position: 'relative', marginLeft: 'auto' }}>
              <button className="cmu-manage-btn" aria-label="Управление сообществом" onClick={() => setMenuOpen((o) => !o)}>
                <Icon name="dots" size={18} />
              </button>
              {menuOpen && (
                <>
                  <div className="fr-menu-backdrop" onClick={() => setMenuOpen(false)} />
                  <div className="fr-menu">
                    <button onClick={invite}>
                      <Icon name="user-plus" size={16} /> Пригласить
                    </button>
                    <button className="fr-menu-danger" onClick={deleteCommunity}>
                      <Icon name="close" size={16} /> Удалить сообщество
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        <nav className="cmu-sections">
          {sections.map((s) => (
            <NavLink key={s.to} to={s.to} end={s.end} className={({ isActive }) => cx('cmu-section', isActive && 'active')}>
              <Icon name={s.icon} size={18} />
              <span>{s.label}</span>
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="cmu-body">
        <Outlet context={community} />
      </div>
    </div>

    {inviteOpen && (
      <Modal title="Пригласить в сообщество" onClose={() => setInviteOpen(false)}>
        <p className="cmu-invite-text">Поделитесь кодом — по нему можно вступить во вкладке «Сообщества».</p>
        <div className="cmu-invite-code">
          <code>{inviteCode || 'генерируем…'}</code>
          <button className="cm-rp-btn primary" onClick={copyCode} disabled={!inviteCode}>
            {copied ? 'Скопировано ✓' : 'Копировать'}
          </button>
        </div>
      </Modal>
    )}
    </>
  )
}

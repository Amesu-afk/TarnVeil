import { NavLink, Outlet, useNavigate, useParams } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import { Icon } from '../../components/ui/Icon'
import { cx } from '../../lib/ui'
import { useAppData } from '../../app/AppData'
import './community.css'

// Оболочка конкретного сообщества: левый сабнав (Обзор/Обсуждения/Голосовые/Участники)
// + область раздела (Outlet). Само сообщество прокидываем разделам через context Outlet'а.
export default function CommunityLayout() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const { servers } = useAppData()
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

  return (
    <div className="cmu-layout">
      <aside className="cmu-nav">
        <button className="cmu-back" onClick={() => nav('/communities')}>
          <Icon name="chevron-right" size={16} className="cmu-back-ic" /> Все сообщества
        </button>
        <div className="cmu-srv">
          <Avatar name={community.name} size={44} />
          <div className="cmu-srv-meta">
            <div className="cmu-srv-name">{community.name}</div>
            <div className="cmu-srv-sub">{community.members.length} участников</div>
          </div>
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
  )
}

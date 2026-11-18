import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import { useAppData } from '../app/AppData'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import CreateSheet from './CreateSheet'
import CreateFlows, { type CreateFlow } from './CreateFlows'

// Левая и правая группы вкладок — между ними по центру «висит» FAB «Создать».
const LEFT = [
  { to: '/', label: 'Главная', icon: 'home', end: true },
  { to: '/messages', label: 'Сообщения', icon: 'chat', badge: 'dms' },
] as const
const RIGHT = [
  { to: '/friends', label: 'Друзья', icon: 'friends' },
  { to: '/communities', label: 'Сообщества', icon: 'communities', badge: 'communities' },
] as const

// Нижняя навигация мобильной версии: 4 вкладки + центральная FAB-кнопка «Создать».
export default function MobileNav() {
  const { unreadDms, unreadSecretDms, unreadGroupDms, unreadByServer } = useAppData()
  const [createOpen, setCreateOpen] = useState(false)
  const [createFlow, setCreateFlow] = useState<CreateFlow | null>(null)
  const totalUnread = Object.values(unreadDms).reduce((a, b) => a + b, 0)
    + Object.values(unreadSecretDms).reduce((a, b) => a + b, 0)
    + Object.values(unreadGroupDms).reduce((a, b) => a + b, 0)
  const totalCommunities = Object.values(unreadByServer).reduce((a, b) => a + b, 0)

  function tab(n: { to: string; label: string; icon: string; end?: boolean; badge?: string }) {
    const count = n.badge === 'dms' ? totalUnread : n.badge === 'communities' ? totalCommunities : 0
    return (
      <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx('m-tab', isActive && 'active')}>
        <span className="m-tab-ic">
          <Icon name={n.icon} size={24} />
          {count > 0 && <span className="m-tab-badge">{count > 9 ? '9+' : count}</span>}
        </span>
        <span className="m-tab-label">{n.label}</span>
      </NavLink>
    )
  }

  return (
    <>
      <nav className="m-nav">
        {LEFT.map(tab)}
        <button
          className={cx('m-fab', createOpen && 'open')}
          onClick={() => setCreateOpen((v) => !v)}
          aria-label={createOpen ? 'Закрыть' : 'Создать'}
        >
          <Icon name={createOpen ? 'close' : 'plus'} size={26} />
        </button>
        {RIGHT.map(tab)}
      </nav>
      {createOpen && (
        <CreateSheet
          onClose={() => setCreateOpen(false)}
          onPick={(flow) => {
            setCreateOpen(false)
            setCreateFlow(flow)
          }}
        />
      )}
      <CreateFlows flow={createFlow} onClose={() => setCreateFlow(null)} />
    </>
  )
}

import { useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import { Icon } from '../../components/ui/Icon'
import { cx } from '../../lib/ui'
import { api } from '../../lib/api'
import { formatLastSeen, plural } from '../../lib/format'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community, type PersonUser } from '../../app/AppData'
import CmSection from './CmSection'

export default function Members() {
  const community = useOutletContext<Community>()
  const { token, user } = useAppCtx()
  const data = useAppData()
  const { online, nameOf } = data
  const [q, setQ] = useState('')
  const [menuFor, setMenuFor] = useState<string | null>(null)

  // Управлять ролями может владелец сообщества, глобальный админ сервиса
  // или участник с ролью «администратор».
  const myRole = community.members.find((m) => m.id === user.id)?.role
  const canManage = community.ownerId === user.id || !!user.isAdmin || myRole === 'admin'

  const query = q.trim().toLowerCase()
  const byName = (a: PersonUser, b: PersonUser) => nameOf(a).localeCompare(nameOf(b), 'ru')
  const roleRank = (r?: string) => (r === 'owner' ? 0 : r === 'admin' ? 1 : r === 'moderator' ? 2 : 3)
  const members = community.members
    .filter((m) => !query || nameOf(m).toLowerCase().includes(query))
    .sort((a, b) => roleRank(a.role) - roleRank(b.role) || byName(a, b))

  const onlineCount = community.members.filter((m) => online.has(m.id)).length
  const adminCount = community.members.filter((m) => m.role === 'admin').length
  const modCount = community.members.filter((m) => m.role === 'moderator').length
  const memberCount = community.members.filter((m) => (m.role || 'member') === 'member').length

  async function setRole(m: PersonUser, role: 'admin' | 'moderator' | 'member') {
    setMenuFor(null)
    try {
      await api.setMemberRole(community.id, m.id, role, token)
      data.reload()
    } catch {
      /* игнор */
    }
  }

  const right = (
    <div>
      <div className="cmu-rp-title">Роли и доступы</div>
      <div className="cmu-roles">
        <div className="cmu-role-item">
          <span className="cmu-role-ic owner">
            <Icon name="shield" size={16} />
          </span>
          <div className="cmu-role-info">
            <div className="cmu-role-name">Владелец</div>
            <div className="cmu-role-desc">Создатель сообщества, полный контроль</div>
          </div>
          <span className="cmu-role-count">1</span>
        </div>
        <div className="cmu-role-item">
          <span className="cmu-role-ic admin">
            <Icon name="shield" size={16} />
          </span>
          <div className="cmu-role-info">
            <div className="cmu-role-name">Администратор</div>
            <div className="cmu-role-desc">Полный доступ, кроме удаления сообщества</div>
          </div>
          <span className="cmu-role-count">{adminCount}</span>
        </div>
        <div className="cmu-role-item">
          <span className="cmu-role-ic mod">
            <Icon name="shield" size={16} />
          </span>
          <div className="cmu-role-info">
            <div className="cmu-role-name">Модератор</div>
            <div className="cmu-role-desc">Управление обсуждениями</div>
          </div>
          <span className="cmu-role-count">{modCount}</span>
        </div>
        <div className="cmu-role-item">
          <span className="cmu-role-ic">
            <Icon name="friends" size={16} />
          </span>
          <div className="cmu-role-info">
            <div className="cmu-role-name">Участник</div>
            <div className="cmu-role-desc">Общение и голос</div>
          </div>
          <span className="cmu-role-count">{memberCount}</span>
        </div>
      </div>
      <div className="cmu-rp-card cmu-soon" style={{ marginTop: 'var(--sp-3)' }}>
        <Icon name="shield" size={16} /> Кастомные роли и тонкие права — на будущее
      </div>
    </div>
  )

  return (
    <CmSection right={right}>
      <div className="cmu-head">
        <h1>Участники</h1>
        <p>Люди и роли {community.name}</p>
      </div>
      <div className="cmu-search">
        <Icon name="search" size={18} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти участника" />
      </div>
      <div className="cmu-meta-line" style={{ marginBottom: 'var(--sp-3)' }}>
        <span className="cmu-mrow-status">
          {community.members.length} {plural(community.members.length, 'участник', 'участника', 'участников')} ·{' '}
          {onlineCount} в сети
        </span>
      </div>
      <div className="cmu-mlist">
        {members.map((m) => {
          const on = online.has(m.id)
          const role = m.role || 'member'
          const showMenu = canManage && m.id !== community.ownerId
          return (
            <div className="cmu-mrow" key={m.id}>
              <Avatar name={nameOf(m)} url={m.avatarUrl} size={40} online={on} />
              <div className="cmu-mrow-info">
                <div className="cmu-mrow-name">
                  {nameOf(m)}
                  {role === 'owner' && <span className="cmu-role owner">Владелец</span>}
                  {role === 'admin' && <span className="cmu-role admin">Админ</span>}
                  {role === 'moderator' && <span className="cmu-role mod">Модератор</span>}
                </div>
                <div className={cx('cmu-mrow-status', on && 'online')}>
                  {on ? data.statusOf(m.id) || 'в сети' : formatLastSeen(m.lastSeenAt)}
                </div>
              </div>
              {showMenu && (
                <div className="cmu-mrow-actions">
                  <button className="cmu-mrow-more" onClick={() => setMenuFor(menuFor === m.id ? null : m.id)}>
                    <Icon name="dots" size={18} />
                  </button>
                  {menuFor === m.id && (
                    <>
                      <div className="fr-menu-backdrop" onClick={() => setMenuFor(null)} />
                      <div className="fr-menu">
                        {role !== 'admin' && (
                          <button onClick={() => setRole(m, 'admin')}>
                            <Icon name="shield" size={16} /> Сделать администратором
                          </button>
                        )}
                        {role !== 'moderator' && (
                          <button onClick={() => setRole(m, 'moderator')}>
                            <Icon name="shield" size={16} /> Сделать модератором
                          </button>
                        )}
                        {role !== 'member' && (
                          <button onClick={() => setRole(m, 'member')}>
                            <Icon name="friends" size={16} /> Снять роль
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </CmSection>
  )
}

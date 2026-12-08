import { useCallback, useEffect, useRef, useState } from 'react'
import { useOutletContext, useNavigate } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import { ProfileAvatar } from '../../components/ui/UserProfile'
import { Icon } from '../../components/ui/Icon'
import { confirmDialog, notifyDialog, reportErrorDialog } from '../../components/ui/Dialogs'
import Modal from '../../components/ui/Modal'
import { cx } from '../../lib/ui'
import { api } from '../../lib/net/api'
import { plural } from '../../lib/format'
import { confirmRemoveFriend } from '../../lib/relationshipPrompts'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community, type PersonUser, useLastSeenLabel } from '../../app/AppData'
import CmSection from './CmSection'

export default function Members() {
  const community = useOutletContext<Community>()
  const nav = useNavigate()
  const { token, user } = useAppCtx()
  const data = useAppData()
  const lastSeenLabel = useLastSeenLabel()
  const { online, nameOf } = data
  const [q, setQ] = useState('')
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [profile, setProfile] = useState<PersonUser | null>(null)
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [addMembersOpen, setAddMembersOpen] = useState(false)
  const [selectedFriends, setSelectedFriends] = useState<string[]>([])
  const [isUpdating, setIsUpdating] = useState(false)
  // Punishment modal
  const [punishTarget, setPunishTarget] = useState<PersonUser | null>(null)
  const [punishType, setPunishType] = useState<'mute' | 'ban' | 'kick'>('mute')
  const [punishReason, setPunishReason] = useState('')
  const [punishDuration, setPunishDuration] = useState('')
  // Полный состав сообщества приходит отдельным запросом: в /servers лежит только
  // предпросмотр первых ста участников. Страницы складываются, поиск выполняет сервер.
  const [members, setMembers] = useState<PersonUser[]>(community.members)
  const [memberTotal, setMemberTotal] = useState(
    community.memberCount ?? community.members.length
  )
  const [membersCursor, setMembersCursor] = useState<string | null>(null)
  const [membersLoading, setMembersLoading] = useState(false)
  const [membersError, setMembersError] = useState('')
  const [roleCounts, setRoleCounts] = useState({ owner: 1, admin: 0, moderator: 0, member: 0 })
  const membersRequestRef = useRef(0)

  const loadMembers = useCallback(
    async (cursor?: string, signal?: AbortSignal) => {
      const requestId = ++membersRequestRef.current
      setMembersLoading(true)
      setMembersError('')
      try {
        const result = await api.listServerMembers(
          community.id,
          token,
          { limit: 100, cursor, search: q.trim() || undefined },
          signal
        )
        if (requestId !== membersRequestRef.current) return
        const page = (result.members || []) as PersonUser[]
        setMembers((prev) => {
          if (!cursor) return page
          const known = new Set(prev.map((member) => member.id))
          return [...prev, ...page.filter((member) => !known.has(member.id))]
        })
        setMembersCursor(result.nextCursor ?? null)
        setMemberTotal(Number(result.memberCount) || page.length)
        if (result.roleCounts) {
          setRoleCounts({
            owner: Number(result.roleCounts.owner) || 0,
            admin: Number(result.roleCounts.admin) || 0,
            moderator: Number(result.roleCounts.moderator) || 0,
            member: Number(result.roleCounts.member) || 0,
          })
        }
      } catch {
        if (signal?.aborted) return
        if (requestId === membersRequestRef.current) {
          setMembersError('Не удалось загрузить участников')
          if (!cursor) setMembers([])
        }
      } finally {
        if (requestId === membersRequestRef.current) setMembersLoading(false)
      }
    },
    [community.id, token, q]
  )

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void loadMembers(undefined, controller.signal)
    }, q.trim() ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [loadMembers, q])

  const reloadAfterChange = () => {
    data.reload()
    void loadMembers()
  }

  async function handleAddMembers() {
    if (!community || selectedFriends.length === 0) return
    setIsUpdating(true)
    try {
      await api.addServerMembers(community.id, selectedFriends, token)
      setAddMembersOpen(false)
      setSelectedFriends([])
      reloadAfterChange()
    } catch (err) {
      reportErrorDialog(err)
    } finally {
      setIsUpdating(false)
    }
  }

  async function removeMember(userId: string) {
    if (!(await confirmDialog({ title: 'Удалить участника из сообщества?', confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.removeServerMember(community.id, userId, token)
      reloadAfterChange()
    } catch (err) {
      reportErrorDialog(err)
    }
  }

  function openPunish(m: PersonUser, type: 'mute' | 'ban' | 'kick') {
    setMenuFor(null)
    setPunishTarget(m)
    setPunishType(type)
    setPunishReason('')
    setPunishDuration('')
  }

  async function submitPunish() {
    if (!punishTarget) return
    setIsUpdating(true)
    try {
      const dur = punishDuration ? parseInt(punishDuration, 10) : undefined
      if (punishType === 'mute') {
        await api.muteServerMember(community.id, punishTarget.id, { reason: punishReason, duration: dur }, token)
      } else if (punishType === 'ban') {
        await api.banServerMember(community.id, punishTarget.id, { reason: punishReason, duration: dur }, token)
      } else {
        await api.kickServerMember(community.id, punishTarget.id, { reason: punishReason }, token)
      }
      setPunishTarget(null)
      reloadAfterChange()
    } catch (err) {
      reportErrorDialog(err)
    } finally {
      setIsUpdating(false)
    }
  }

  async function handleUnmute(userId: string) {
    setMenuFor(null)
    try {
      await api.unmuteServerMember(community.id, userId, token)
      reloadAfterChange()
    } catch (err) {
      reportErrorDialog(err)
    }
  }

  async function transferOwner(userId: string) {
    if (!(await confirmDialog({ title: 'Передать права владельца?', message: 'Вы станете администратором.', confirmLabel: 'Передать' }))) return
    try {
      await api.transferServerOwner(community.id, userId, token)
      reloadAfterChange()
    } catch (err) {
      reportErrorDialog(err)
    }
  }

  async function handleAddFriend(f: PersonUser) {
    const res = await data.addFriend(f.username)
    setAddMsg({ ok: res.ok, text: res.message })
  }

  async function handleRemoveFriend(f: PersonUser) {
    if (await confirmRemoveFriend(nameOf(f))) {
      const result = await data.removeFriend(f.id)
      if (!result.ok) notifyDialog(result.message ?? 'Не удалось удалить друга')
    }
  }

  // Управлять ролями может владелец сообщества, глобальный админ сервиса
  // или участник с ролью «администратор».
  const roleRank = (r?: string) => (r === 'owner' ? 0 : r === 'admin' ? 1 : r === 'moderator' ? 2 : 3)
  const myRole = community.myRole ?? community.members.find((m) => m.id === user.id)?.role
  const canManage = community.ownerId === user.id || !!user.isAdmin || myRole === 'admin'
  const canModerate = canManage || myRole === 'moderator'
  // Можно ли наказать конкретного участника (иерархия)
  const myRank = roleRank(community.ownerId === user.id ? 'owner' : myRole)
  const canPunishMember = (m: PersonUser) => {
    const targetRank = roleRank(m.id === community.ownerId ? 'owner' : m.role)
    return myRank < targetRank
  }

  const byName = (a: PersonUser, b: PersonUser) => nameOf(a).localeCompare(nameOf(b), 'ru')
  const sortedMembers = [...members].sort(
    (a, b) => roleRank(a.role) - roleRank(b.role) || byName(a, b)
  )

  const onlineCount = members.filter((m) => online.has(m.id)).length
  const adminCount = roleCounts.admin
  const modCount = roleCounts.moderator
  const memberCount = roleCounts.member

  async function setRole(m: PersonUser, role: 'admin' | 'moderator' | 'member') {
    setMenuFor(null)
    try {
      await api.setMemberRole(community.id, m.id, role, token)
      reloadAfterChange()
    } catch {
      setMembersError('Не удалось изменить роль')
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
            <div className="cmu-role-desc">Управление текстовыми каналами</div>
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
      <div style={{ display: 'flex', gap: 12, marginBottom: 'var(--sp-3)' }}>
        <div className="cmu-search" style={{ flex: 1, marginBottom: 0 }}>
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти участника" />
        </div>
        {canManage && (
          <button className="fr-btn-primary" onClick={() => { setSelectedFriends([]); setAddMembersOpen(true) }}>
            <Icon name="user-plus" size={16} /> Добавить
          </button>
        )}
      </div>
      <div className="cmu-meta-line" style={{ marginBottom: 'var(--sp-3)' }}>
        <span className="cmu-mrow-status">
          {memberTotal} {plural(memberTotal, 'участник', 'участника', 'участников')} ·{' '}
          {onlineCount} в сети
        </span>
      </div>
      {membersLoading && (
        <div className="settings-hint" style={{ marginBottom: 'var(--sp-2)' }}>Загрузка участников…</div>
      )}
      {membersError && (
        <div className="settings-hint" style={{ color: 'var(--danger)', display: 'flex', alignItems: 'center', gap: 8 }}>
          {membersError}
          <button className="fr-btn-ghost" type="button" onClick={() => void loadMembers()}>Повторить</button>
        </div>
      )}
      <div className="cmu-mlist">
        {sortedMembers.map((m) => {
          const on = online.has(m.id)
          const role = m.role || 'member'
          const showMenu = (canManage || canModerate) && m.id !== community.ownerId && m.id !== user.id
          return (
            <div
              className="cmu-mrow"
              key={m.id}
              role="button"
              tabIndex={0}
              onClick={() => { setProfile(m); setAddMsg(null) }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                setProfile(m)
                setAddMsg(null)
              }}
              style={{ cursor: 'pointer' }}
            >
              <Avatar name={nameOf(m)} url={m.avatarUrl} size={40} online={on} />
              <div className="cmu-mrow-info">
                <div className="cmu-mrow-name">
                  {nameOf(m)}
                  {role === 'owner' && <span className="cmu-role owner">Владелец</span>}
                  {role === 'admin' && <span className="cmu-role admin">Админ</span>}
                  {role === 'moderator' && <span className="cmu-role mod">Модератор</span>}
                </div>
                <div className={cx('cmu-mrow-status', on && 'online')}>
                  {on ? data.statusOf(m.id) || 'в сети' : lastSeenLabel(m.id, m.lastSeenAt)}
                </div>
              </div>
              {showMenu && (
                <div className="cmu-mrow-actions">
                  <button className="cmu-mrow-more" onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === m.id ? null : m.id); }}>
                    <Icon name="dots" size={18} />
                  </button>
                  {menuFor === m.id && (
                    <>
                      <div className="fr-menu-backdrop" onClick={() => setMenuFor(null)} />
                      <div className="fr-menu">
                        {community.ownerId === user.id && (
                          <button className="fr-menu-danger" onClick={() => transferOwner(m.id)}>
                            <Icon name="shield" size={16} /> Передать права владельца
                          </button>
                        )}
                        {role !== 'admin' && canManage && (
                          <button onClick={() => setRole(m, 'admin')}>
                            <Icon name="shield" size={16} /> Сделать администратором
                          </button>
                        )}
                        {role !== 'moderator' && canManage && (
                          <button onClick={() => setRole(m, 'moderator')}>
                            <Icon name="shield" size={16} /> Сделать модератором
                          </button>
                        )}
                        {role !== 'member' && canManage && (
                          <button onClick={() => setRole(m, 'member')}>
                            <Icon name="friends" size={16} /> Снять роль
                          </button>
                        )}
                        {canPunishMember(m) && (
                          <>
                            <div style={{ height: 1, background: 'var(--line)', margin: '4px 0' }} />
                            <button onClick={() => openPunish(m, 'mute')}>
                              <Icon name="close" size={16} /> Замутить
                            </button>
                            <button onClick={() => handleUnmute(m.id)}>
                              <Icon name="close" size={16} /> Снять мут
                            </button>
                            <button className="fr-menu-danger" onClick={() => openPunish(m, 'kick')}>
                              <Icon name="close" size={16} /> Кикнуть
                            </button>
                            <button className="fr-menu-danger" onClick={() => openPunish(m, 'ban')}>
                              <Icon name="close" size={16} /> Забанить
                            </button>
                          </>
                        )}
                        {!canPunishMember(m) && canManage && (
                          <>
                            <div style={{ height: 1, background: 'var(--line)', margin: '4px 0' }} />
                            <button className="fr-menu-danger" onClick={() => removeMember(m.id)}>
                              <Icon name="close" size={16} /> Удалить из сообщества
                            </button>
                          </>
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
      {membersCursor && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--sp-3)' }}>
          <button
            type="button"
            className="fr-btn-ghost"
            disabled={membersLoading}
            onClick={() => void loadMembers(membersCursor)}
          >
            {membersLoading ? 'Загрузка…' : 'Показать ещё'}
          </button>
        </div>
      )}

      {profile && (
        <Modal title="Профиль" onClose={() => setProfile(null)}>
          <div className="fr-profile">
            <ExpandableAvatar name={nameOf(profile)} url={profile.avatarUrl} size={72} online={online.has(profile.id)} />
            <div className="fr-profile-name">{nameOf(profile)}</div>
            <div className={cx('fr-profile-status', online.has(profile.id) && 'online')}>
              {online.has(profile.id) ? data.statusOf(profile.id) || 'в сети' : lastSeenLabel(profile.id, profile.lastSeenAt)}
            </div>
            {profile.id !== user.id && (
              <div className="fr-profile-actions">
                <button
                  className="fr-btn-primary"
                  onClick={() => {
                    const f = profile
                    setProfile(null)
                    void nav(`/messages/${f.id}`)
                  }}
                >
                  <Icon name="chat" size={16} /> Написать
                </button>
                {data.friends.some((f) => f.id === profile.id) ? (
                  <button className="fr-btn-ghost" onClick={() => handleRemoveFriend(profile)}>
                    Удалить из друзей
                  </button>
                ) : (
                  <button className="fr-btn-primary" onClick={() => handleAddFriend(profile)}>
                    <Icon name="user-plus" size={16} /> В друзья
                  </button>
                )}
              </div>
            )}
            {addMsg && <div className={cx('fr-add-msg', addMsg.ok ? 'ok' : 'err')} style={{marginTop: 10}}>{addMsg.text}</div>}
          </div>
        </Modal>
      )}

      {addMembersOpen && (
        <Modal title="Добавить участников" onClose={() => setAddMembersOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.friends.filter(f => !members.some(m => m.id === f.id)).length === 0 ? (
                <div className="ms-empty">Нет друзей для добавления</div>
              ) : (
                data.friends.filter(f => !members.some(m => m.id === f.id)).map(f => (
                  <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 4 }}>
                    <input id={`community-member-${f.id}`} type="checkbox" checked={selectedFriends.includes(f.id)} onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedFriends(prev => [...prev, f.id])
                      } else {
                        setSelectedFriends(prev => prev.filter(id => id !== f.id))
                      }
                    }} />
                    <ProfileAvatar user={f} size={32} online={online.has(f.id)} />
                    <label htmlFor={`community-member-${f.id}`} style={{ flex: 1, cursor: 'pointer' }}>{nameOf(f)}</label>
                  </div>
                ))
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="fr-btn" onClick={() => setAddMembersOpen(false)}>Отмена</button>
              <button type="button" className="fr-btn-primary" disabled={isUpdating || selectedFriends.length === 0} onClick={handleAddMembers}>Добавить</button>
            </div>
          </div>
        </Modal>
      )}

      {punishTarget && (
        <Modal title={punishType === 'mute' ? 'Замутить' : punishType === 'ban' ? 'Забанить' : 'Кикнуть'} onClose={() => setPunishTarget(null)}>
          <div className="cmu-settings-form">
            <div className="cmu-set-header">
              <ProfileAvatar user={punishTarget} size={48} />
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, color: 'var(--text-bright)' }}>{nameOf(punishTarget)}</div>
                <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>@{punishTarget.username}</div>
              </div>
            </div>
            <div className="cmu-set-field">
              <label className="cmu-set-label">ПРИЧИНА (ОПЦИОНАЛЬНО)</label>
              <textarea className="cmu-set-textarea" value={punishReason} onChange={e => setPunishReason(e.target.value)} maxLength={200} rows={2} placeholder="Укажите причину наказания..." />
            </div>
            {punishType !== 'kick' && (
              <div className="cmu-set-field">
                <label className="cmu-set-label">СРОК (В МИНУТАХ, ПУСТО = БЕССРОЧНО)</label>
                <input className="cmu-set-input" type="number" min={1} value={punishDuration} onChange={e => setPunishDuration(e.target.value)} placeholder="Бессрочно" />
              </div>
            )}
            <div className="cmu-set-footer">
              <button type="button" className="fr-btn" onClick={() => setPunishTarget(null)}>Отмена</button>
              <button
                type="button"
                className="fr-btn-primary"
                style={punishType !== 'mute' ? { background: 'var(--danger)' } : undefined}
                disabled={isUpdating}
                onClick={submitPunish}
              >
                {punishType === 'mute' ? 'Замутить' : punishType === 'ban' ? 'Забанить' : 'Кикнуть'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </CmSection>
  )
}

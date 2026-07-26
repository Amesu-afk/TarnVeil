import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import { ProfileName, useUserProfile } from '../../components/ui/UserProfile'
import InviteModal from '../../components/ui/InviteModal'
import { Icon } from '../../components/ui/Icon'
import { api } from '../../lib/api'
import { fileUrl } from '../../lib/api'
import { formatAgo, plural } from '../../lib/format'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import { useIsMobile } from '../../lib/useIsMobile'
import CmSection from './CmSection'

interface DiscussionLite {
  id: string
  title: string
  pinned: boolean
  posts: number
  updatedAt: string
}

export default function Overview() {
  const community = useOutletContext<Community>()
  const { token } = useAppCtx()
  const { online, nameOf } = useAppData()
  const isMobile = useIsMobile()
  const { openUserProfile } = useUserProfile()

  const [inviteOpen, setInviteOpen] = useState(false)
  const [discussions, setDiscussions] = useState<DiscussionLite[]>([])

  // Лента последних обсуждений для блока «Активные обсуждения» (данные пер-сообщество).
  useEffect(() => {
    let cancelled = false
    api
      .listDiscussions(community.id, token)
      .then((d) => {
        if (!cancelled) setDiscussions(d.discussions)
      })
      .catch(() => {
        if (!cancelled) setDiscussions([])
      })
    return () => {
      cancelled = true
    }
  }, [community.id, token])

  const onlineMembers = community.members.filter((m) => online.has(m.id))
  const owner = community.members.find((m) => m.id === community.ownerId)
  const base = `/communities/${community.id}`
  const activeDiscussions = [...discussions]
    .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
    .slice(0, 4)

  const triggerToggle = () => {
    const defaultBtn = document.querySelector('.cmu-center > .cmu-mobile-tools .cmu-right-toggle') as HTMLButtonElement | null
    defaultBtn?.click()
  }

  const right = (
    <div>
      <div className="cmu-rp-title">О сообществе</div>
      <div className="cmu-rp-card">
        <div className="cmu-rp-row">
          <span>Владелец</span>
          {owner ? <ProfileName user={owner} className="cmu-rp-owner" /> : <b>—</b>}
        </div>
        <div className="cmu-rp-row">
          <span>Участников</span>
          <b>{community.members.length}</b>
        </div>
        <div className="cmu-rp-row">
          <span>Каналов</span>
          <b>{community.channels.length}</b>
        </div>
        <div className="cmu-rp-row">
          <span>В сети</span>
          <b>{onlineMembers.length}</b>
        </div>
      </div>
      <div className="cmu-rp-card cmu-soon">
        <Icon name="shield" size={16} /> Обсуждения, голосовые, события и роли — в разделах слева
      </div>
    </div>
  )
  const bannerSrc = community.bannerUrl ? fileUrl(community.bannerUrl) : null
  const bannerFit = community.bannerFit || 'contain'

  return (
    <CmSection right={right}>
      <div className={bannerSrc ? `cmu-banner has-cover fit-${bannerFit}` : 'cmu-banner'}>
        {bannerSrc && (
          <div className="cmu-banner-media">
            <div
              className="cmu-banner-media-backdrop"
              aria-hidden="true"
              style={{ backgroundImage: `url(${bannerSrc})` }}
            />
            <img className={`cmu-banner-media-image fit-${bannerFit}`} src={bannerSrc} alt="" />
          </div>
        )}
        <div className="cmu-banner-content">
          <ExpandableAvatar name={community.name} url={community.avatarUrl} size={64} />
          <div className="cmu-banner-info">
            <h1>{community.name}</h1>
            <div className="cmu-banner-stats">
              <span>
                <Icon name="friends" size={15} /> {community.members.length}{' '}
                {plural(community.members.length, 'участник', 'участника', 'участников')}
              </span>
              <span>
                <Icon name="chat" size={15} /> {community.channels.length}{' '}
                {plural(community.channels.length, 'канал', 'канала', 'каналов')}
              </span>
              <span>
                <span className="cmu-dot" /> {onlineMembers.length} в сети
              </span>
            </div>
          </div>
          <div className="cmu-banner-actions">
            <button className="cmu-invite-btn" onClick={() => setInviteOpen(true)}>
              <Icon name="user-plus" size={18} /> Пригласить
            </button>
            {!isMobile && (
              <button
                type="button"
                className="cmu-right-toggle"
                onClick={triggerToggle}
                aria-label="Показать панель"
              >
                <Icon name="menu" size={18} />
                <span>Панель</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <h2 className="cmu-sec">Сейчас в сети — {onlineMembers.length}</h2>
      {onlineMembers.length === 0 ? (
        <div className="cmu-empty">Сейчас никого нет в сети</div>
      ) : (
        <div className="cmu-members-grid">
          {onlineMembers.slice(0, 8).map((m) => (
            <button type="button" className="cmu-member-chip" key={m.id} onClick={() => openUserProfile(m)}>
              <Avatar name={nameOf(m)} url={m.avatarUrl} size={36} online />
              <span>{nameOf(m)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="cmu-sec-head">
        <h2 className="cmu-sec">Участники</h2>
        <Link className="cmu-link" to={`${base}/members`}>
          Все участники ›
        </Link>
      </div>
      <div className="cmu-members-grid">
        {community.members.slice(0, 8).map((m) => (
          <button type="button" className="cmu-member-chip" key={m.id} onClick={() => openUserProfile(m)}>
            <Avatar name={nameOf(m)} url={m.avatarUrl} size={36} online={online.has(m.id)} />
            <span>{nameOf(m)}</span>
          </button>
        ))}
      </div>

      <div className="cmu-sec-head">
        <h2 className="cmu-sec">Активные обсуждения</h2>
        <Link className="cmu-link" to={`${base}/discussions`}>
          Все темы ›
        </Link>
      </div>
      {activeDiscussions.length === 0 ? (
        <div className="cmu-empty">
          Обсуждений пока нет —{' '}
          <Link className="cmu-link" to={`${base}/discussions`}>
            начните первое
          </Link>
          .
        </div>
      ) : (
        <div className="cmu-disc-list">
          {activeDiscussions.map((d) => (
            <Link className="cmu-disc-row" key={d.id} to={`${base}/discussions/${d.id}`}>
              <span className="cmu-disc-ic">
                <Icon name="chat" size={18} />
              </span>
              <div className="cmu-disc-info">
                <div className="cmu-disc-title">
                  {d.pinned && <Icon name="pin" size={13} className="cmu-disc-pin" />}
                  {d.title}
                </div>
                <div className="cmu-disc-sub">
                  {d.posts} {plural(d.posts, 'сообщение', 'сообщения', 'сообщений')} · {formatAgo(d.updatedAt)}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      {inviteOpen && (
        <InviteModal
          serverId={community.id}
          serverName={community.name}
          memberIds={community.members.map((m) => m.id)}
          token={token}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </CmSection>
  )
}

import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import { useUserProfile } from '../../components/ui/UserProfile'
import InviteModal from '../../components/ui/InviteModal'
import { Icon } from '../../components/ui/Icon'
import { api } from '../../lib/net/api'
import { fileUrl } from '../../lib/net/api'
import { formatAgo, plural } from '../../lib/format'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community, type PersonUser } from '../../app/AppData'
import { useIsMobile } from '../../hooks/useIsMobile'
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
  const channelCount = discussions.length + community.channels.filter((c) => c.type === 'voice').length
  const base = `/communities/${community.id}`
  const activeDiscussions = [...discussions]
    .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
    .slice(0, 4)

  function memberButton(member: PersonUser) {
    return (
      <button type="button" className="cmu-member-chip" key={member.id} title={nameOf(member)} onClick={() => openUserProfile(member)}>
        <span className="cmu-member-avatar">
          <Avatar name={nameOf(member)} url={member.avatarUrl} size={isMobile ? 44 : 36} online={online.has(member.id)} />
          {member.id === community.ownerId && (
            <span className="cmu-owner-badge" role="img" aria-label="Владелец" title="Владелец">
              <Icon name="crown" size={14} />
            </span>
          )}
        </span>
        <span data-i18n-skip>{nameOf(member)}</span>
      </button>
    )
  }

  const right = (
    <div className="cmu-panel-members">
      <h2 className="cmu-rp-title">Участники <span className="cmu-rp-count">{community.memberCount ?? community.members.length}</span></h2>
      <div className="cmu-members-grid">
        {community.members.map(memberButton)}
      </div>
    </div>
  )
  const bannerSrc = community.bannerUrl ? fileUrl(community.bannerUrl) : null
  const bannerFit = community.bannerFit || 'contain'

  return (
    <CmSection right={right}>
      {(openPanel) => <>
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
          <ExpandableAvatar name={community.name} url={community.avatarUrl} size={isMobile ? 44 : 64} />
          <div className="cmu-banner-info">
            <h1 title={community.name} data-i18n-skip>{community.name}</h1>
            <div className="cmu-banner-stats">
              <span>
                <Icon name="friends" size={15} /> {community.memberCount ?? community.members.length}{' '}
                {plural(community.memberCount ?? community.members.length, 'участник', 'участника', 'участников')}
              </span>
              <span>
                <Icon name="chat" size={15} /> {channelCount}{' '}
                {plural(channelCount, 'канал', 'канала', 'каналов')}
              </span>
              <span>
                <span className="cmu-dot" /> {onlineMembers.length} в сети
              </span>
            </div>
          </div>
          <div className="cmu-banner-actions">
            <button type="button" className="cmu-invite-btn" aria-label="Пригласить" title="Пригласить" onClick={() => setInviteOpen(true)}>
              <Icon name="user-plus" size={18} /> <span className="cmu-invite-label">Пригласить</span>
            </button>
            {!isMobile && (
              <button
                type="button"
                className="cmu-right-toggle"
                onClick={openPanel}
                aria-label="Показать панель"
              >
                <Icon name="menu" size={18} />
                <span>Панель</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="cmu-sec-head">
        <h2 className="cmu-sec">Сейчас в сети — {onlineMembers.length}</h2>
        <button type="button" className="cmu-link" onClick={openPanel}>Все участники ›</button>
      </div>
      {onlineMembers.length === 0 ? (
        <div className="cmu-empty">Сейчас никого нет в сети</div>
      ) : (
        <div className="cmu-members-grid">
          {onlineMembers.slice(0, 8).map(memberButton)}
        </div>
      )}

      <div className="cmu-sec-head">
        <h2 className="cmu-sec">Активные каналы</h2>
        <Link className="cmu-link" to={`${base}/discussions`}>
          Все каналы ›
        </Link>
      </div>
      {activeDiscussions.length === 0 ? (
        <div className="cmu-empty">
          Текстовых каналов пока нет —{' '}
          <Link className="cmu-link" to={`${base}/discussions`}>
            создайте первый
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
          memberIds={community.members.map((m) => m.id)}
          token={token}
          onClose={() => setInviteOpen(false)}
        />
      )}
      </>}
    </CmSection>
  )
}

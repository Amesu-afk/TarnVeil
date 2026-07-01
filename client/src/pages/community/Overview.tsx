import { useEffect, useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import { api } from '../../lib/api'
import { fileUrl } from '../../lib/api'
import { formatAgo } from '../../lib/format'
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

function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return one
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return few
  return many
}

export default function Overview() {
  const community = useOutletContext<Community>()
  const { token } = useAppCtx()
  const { online, nameOf } = useAppData()
  const isMobile = useIsMobile()

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [copied, setCopied] = useState(false)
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

  async function invite() {
    setInviteOpen(true)
    setInviteCode('')
    setCopied(false)
    try {
      const r = await api.createInvite(community.id, token)
      setInviteCode(r.code)
    } catch {
      setInviteCode('—')
    }
  }
  function copyCode() {
    navigator.clipboard
      ?.writeText(inviteCode)
      .then(() => setCopied(true))
      .catch(() => {})
  }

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
          <b>{owner ? nameOf(owner) : '—'}</b>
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

  return (
    <CmSection right={right}>
      <div
        className="cmu-banner"
        style={{
          backgroundImage: community.bannerUrl
            ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${fileUrl(community.bannerUrl)})`
            : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          borderBottom: community.bannerUrl ? 'none' : undefined,
          textShadow: community.bannerUrl ? '0 1px 2px rgba(0,0,0,0.8)' : undefined,
        }}
      >
        <Avatar name={community.name} url={community.avatarUrl} size={64} />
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
          <button className="cmu-invite-btn" onClick={invite}>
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

      <h2 className="cmu-sec">Сейчас в сети — {onlineMembers.length}</h2>
      {onlineMembers.length === 0 ? (
        <div className="cmu-empty">Сейчас никого нет в сети</div>
      ) : (
        <div className="cmu-members-grid">
          {onlineMembers.slice(0, 8).map((m) => (
            <div className="cmu-member-chip" key={m.id}>
              <Avatar name={nameOf(m)} url={m.avatarUrl} size={36} online />
              <span>{nameOf(m)}</span>
            </div>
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
          <div className="cmu-member-chip" key={m.id}>
            <Avatar name={nameOf(m)} url={m.avatarUrl} size={36} online={online.has(m.id)} />
            <span>{nameOf(m)}</span>
          </div>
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
    </CmSection>
  )
}

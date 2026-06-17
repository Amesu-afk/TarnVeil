import { useState } from 'react'
import { Link, useOutletContext } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import { api } from '../../lib/api'
import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import CmSection from './CmSection'

export default function Overview() {
  const community = useOutletContext<Community>()
  const { token } = useAppCtx()
  const { online, nameOf } = useAppData()

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [copied, setCopied] = useState(false)

  const onlineMembers = community.members.filter((m) => online.has(m.id))
  const owner = community.members.find((m) => m.id === community.ownerId)
  const base = `/communities/${community.id}`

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
        <Icon name="shield" size={16} /> Правила, события и роли — в Фазе 2
      </div>
    </div>
  )

  return (
    <CmSection right={right}>
      <div className="cmu-banner">
        <Avatar name={community.name} size={64} />
        <div className="cmu-banner-info">
          <h1>{community.name}</h1>
          <div className="cmu-banner-stats">
            <span>
              <Icon name="friends" size={15} /> {community.members.length} участников
            </span>
            <span>
              <Icon name="chat" size={15} /> {community.channels.length} каналов
            </span>
            <span>
              <span className="cmu-dot" /> {onlineMembers.length} в сети
            </span>
          </div>
        </div>
        <button className="cmu-invite-btn" onClick={invite}>
          <Icon name="user-plus" size={18} /> Пригласить
        </button>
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

      <h2 className="cmu-sec">Активные обсуждения</h2>
      <div className="cmu-soon-block">
        <Icon name="chat" size={22} />
        <div>
          <b>Обсуждения скоро</b>
          <p>Форумные темы появятся в Фазе 2 — заменим текстовые каналы тредами.</p>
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
    </CmSection>
  )
}

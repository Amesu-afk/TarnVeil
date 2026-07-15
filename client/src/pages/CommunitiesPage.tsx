import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import { ProfileAvatar } from '../components/ui/UserProfile'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { avatarColor, cx } from '../lib/ui'
import { api, fileUrl } from '../lib/api'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Community } from '../app/AppData'
import { useIsMobile } from '../lib/useIsMobile'
import MobileCommunities from './mobile/MobileCommunities'
import './communities.css'

type Tab = 'all' | 'managed'

function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return one
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return few
  return many
}

function DesktopCommunities() {
  const nav = useNavigate()
  const { token, user } = useAppCtx()
  const meId = user.id
  const data = useAppData()
  const { servers, nameOf } = data

  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createMsg, setCreateMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [joinCode, setJoinCode] = useState('')
  const [joinMsg, setJoinMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const managedCount = servers.filter((s) => s.ownerId === meId).length
  const query = q.trim().toLowerCase()
  let shown = servers.filter((s) => !query || s.name.toLowerCase().includes(query))
  if (tab === 'managed') shown = shown.filter((s) => s.ownerId === meId)
  const counts: Record<Tab, number> = { all: servers.length, managed: managedCount }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    const name = createName.trim()
    if (!name || busy) return
    setBusy(true)
    try {
      await api.createServer(name, token)
      data.reload()
      setCreateName('')
      setCreateMsg(null)
      setCreateOpen(false) // закрываем модалку — новое сообщество появится в списке после reload
    } catch (err) {
      setCreateMsg({ ok: false, text: err instanceof Error ? err.message : 'Не удалось создать' })
    } finally {
      setBusy(false)
    }
  }
  async function handleJoin(e: FormEvent) {
    e.preventDefault()
    const code = joinCode.trim()
    if (!code || busy) return
    setBusy(true)
    try {
      await api.joinByCode(code, token)
      data.reload()
      setJoinMsg({ ok: true, text: 'Вы вступили в сообщество ✓' })
      setJoinCode('')
    } catch (err) {
      setJoinMsg({ ok: false, text: err instanceof Error ? err.message : 'Неверный код' })
    } finally {
      setBusy(false)
    }
  }

  function renderCard(s: Community) {
    const owner = s.ownerId === meId
    const channelCount = s.channels.length
    const themed = Boolean(s.bannerUrl)
    return (
      <div
        className={cx('cm-card', themed && 'themed')}
        key={s.id}
        style={
          themed
            ? {
                backgroundImage: `linear-gradient(90deg, rgba(14,14,20,0.52) 0%, rgba(14,14,20,0.44) 42%, rgba(14,14,20,0.74) 100%), url(${fileUrl(s.bannerUrl!)})`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              }
            : undefined
        }
      >
        <div className="cm-accent" style={{ background: avatarColor(s.name) }} />
        <div className="cm-card-row">
          <Avatar name={s.name} url={s.avatarUrl} size={56} />
          <div className="cm-card-info">
            <div className="cm-card-name">
              {s.name}
              {owner && <span className="cm-badge">управляю</span>}
            </div>
            <div className="cm-card-sub">
              {s.members.length} {plural(s.members.length, 'участник', 'участника', 'участников')} · {channelCount}{' '}
              {plural(channelCount, 'канал', 'канала', 'каналов')}
            </div>
            <div className="cm-card-avatars">
              {s.members.slice(0, 5).map((m) => (
                <ProfileAvatar key={m.id} user={m} size={26} className="cm-mini" />
              ))}
              {s.members.length > 5 && <span className="cm-more">+{s.members.length - 5}</span>}
            </div>
          </div>
          <button className="cm-open" onClick={() => nav(`/communities/${s.id}`)}>
            Открыть
          </button>
        </div>
      </div>
    )
  }

  const sidebar = (
    <div className="cm-side">
      <div className="cm-side-title">Сообщества</div>
      <nav className="cm-filters">
        {([['all', 'Все'], ['managed', 'Управляю']] as [Tab, string][]).map(([key, label]) => (
          <button key={key} className={cx('cm-filter', tab === key && 'active')} onClick={() => setTab(key)}>
            <Icon name={key === 'managed' ? 'shield' : 'communities'} size={18} />
            <span className="cm-filter-label">{label}</span>
            <span className="cm-filter-count">{counts[key]}</span>
          </button>
        ))}
      </nav>
    </div>
  )

  const right = (
    <div>
      <div className="cm-rp-title">Создать или вступить</div>
      <div className="cm-rp-card">
        <div className="cm-rp-head">Новое сообщество</div>
        <p className="cm-rp-text">Своё пространство для общения и обсуждений.</p>
        <button
          className="cm-rp-btn primary"
          onClick={() => {
            setCreateMsg(null)
            setCreateOpen(true)
          }}
        >
          <Icon name="community-plus" size={18} /> Создать сообщество
        </button>
      </div>
      <div className="cm-rp-card">
        <div className="cm-rp-head">Есть код приглашения?</div>
        <form onSubmit={handleJoin}>
          <input
            className="cm-rp-input"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
            placeholder="Введите код"
          />
          <button type="submit" className="cm-rp-btn" disabled={busy}>
            <Icon name="link" size={18} /> Присоединиться
          </button>
        </form>
        {joinMsg && <div className={cx('cm-msg', joinMsg.ok ? 'ok' : 'err')}>{joinMsg.text}</div>}
      </div>
    </div>
  )

  return (
    <>
      <PageShell sidebar={sidebar} right={right}>
        <div className="cm-list-head">
          <h1>Мои сообщества</h1>
          <p>Выберите сообщество, чтобы открыть его разделы</p>
        </div>
        <div className="cm-search">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти сообщество" />
        </div>
        <div className="cm-cards">
          {shown.length ? (
            shown.map(renderCard)
          ) : (
            <div className="cm-empty">
              {query ? 'Ничего не найдено' : 'У вас пока нет сообществ. Создайте своё или вступите по коду — справа.'}
            </div>
          )}
        </div>
      </PageShell>

      {createOpen && (
        <Modal title="Создать сообщество" onClose={() => setCreateOpen(false)}>
          <form className="cm-form" onSubmit={handleCreate}>
            <label>Название</label>
            <input
              autoFocus
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              placeholder="Например, Игровая компания"
            />
            {createMsg && <div className={cx('cm-msg', createMsg.ok ? 'ok' : 'err')}>{createMsg.text}</div>}
            <button type="submit" className="cm-rp-btn primary cm-form-submit" disabled={busy}>
              <Icon name="community-plus" size={16} /> Создать
            </button>
          </form>
        </Modal>
      )}
    </>
  )
}

// На узких экранах — отдельный мобильный экран, иначе десктопный.
export default function CommunitiesPage() {
  const isMobile = useIsMobile()
  return isMobile ? <MobileCommunities /> : <DesktopCommunities />
}

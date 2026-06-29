import { useState, useRef, type ChangeEvent, type FormEvent } from 'react'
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
  const { servers, reload } = useAppData()
  const { token, user } = useAppCtx()
  const [menuOpen, setMenuOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [inviteMaxUses, setInviteMaxUses] = useState(0)
  const [inviteExpiresIn, setInviteExpiresIn] = useState(0)
  const [isGeneratingInvite, setIsGeneratingInvite] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editAvatarUrl, setEditAvatarUrl] = useState<string | null>(null)
  const [editBannerUrl, setEditBannerUrl] = useState<string | null>(null)
  const [editOnboardingEnabled, setEditOnboardingEnabled] = useState(false)
  const [editRules, setEditRules] = useState('')
  const [settingsTab, setSettingsTab] = useState<'general' | 'onboarding'>('general')
  const [isUpdating, setIsUpdating] = useState(false)
  const [isAcceptingRules, setIsAcceptingRules] = useState(false)
  const groupAvatarRef = useRef<HTMLInputElement>(null)
  const groupBannerRef = useRef<HTMLInputElement>(null)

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
  const myRole = community.members.find((m: any) => m.id === user.id)?.role
  const myRulesAccepted = community.members.find((m: any) => m.id === user.id)?.rulesAccepted
  const isOwner = community.ownerId === user.id
  const canManageCommunity = isOwner || !!user.isAdmin || myRole === 'admin'
  const needsOnboarding = community.onboardingEnabled && myRole !== 'owner' && myRole !== 'admin' && myRole !== 'moderator' && myRulesAccepted === false

  const sections = [
    { to: base, label: 'Обзор', icon: 'home', end: true },
    { to: `${base}/discussions`, label: 'Обсуждения', icon: 'chat', end: false },
    { to: `${base}/voice`, label: 'Голосовые', icon: 'headphones', end: false },
    { to: `${base}/members`, label: 'Участники', icon: 'friends', end: false },
  ]
  if (canManageCommunity) {
    sections.push({ to: `${base}/audit`, label: 'Журнал', icon: 'shield', end: false })
  }
  async function generateInvite(maxUses = inviteMaxUses, expiresIn = inviteExpiresIn) {
    setIsGeneratingInvite(true)
    try {
      const r = await api.createInvite(community!.id, token, { maxUses, expiresIn })
      setInviteCode(r.code)
      setCopied(false)
    } catch {
      setInviteCode('—')
    } finally {
      setIsGeneratingInvite(false)
    }
  }

  async function invite() {
    setMenuOpen(false)
    setInviteOpen(true)
    setInviteCode('')
    setCopied(false)
    setInviteMaxUses(0)
    setInviteExpiresIn(0)
    generateInvite(0, 0)
  }
  function copyCode() {
    navigator.clipboard?.writeText(inviteCode).then(() => setCopied(true)).catch(() => {})
  }
  async function deleteCommunity() {
    setMenuOpen(false)
    const conf = window.prompt(`Чтобы удалить сообщество, введите его название:\n${community!.name}`)
    if (conf !== community!.name) return
    try {
      await api.deleteServer(community!.id, token)
      nav('/communities')
    } catch {
      /* игнор */
    }
  }
  
  async function leaveCommunity() {
    setMenuOpen(false)
    if (!window.confirm(`Выйти из сообщества «${community!.name}»?`)) return
    try {
      await api.removeServerMember(community!.id, user.id, token)
      nav('/communities')
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    }
  }

  async function handleUpdateCommunity(e: FormEvent) {
    e.preventDefault()
    if (!community) return
    setIsUpdating(true)
    try {
      await api.updateServer(community.id, { 
        name: editName, 
        description: editDescription,
        avatarUrl: editAvatarUrl,
        bannerUrl: editBannerUrl,
        onboardingEnabled: editOnboardingEnabled,
        rules: editRules
      }, token)
      setSettingsOpen(false)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsUpdating(false)
    }
  }

  async function uploadCommunityAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) return alert('Файл слишком большой (до 5 МБ)')
    try {
      setIsUpdating(true)
      const res = await api.uploadFile(file, token)
      setEditAvatarUrl(res.url)
    } catch (err) {
      alert('Не удалось загрузить аватар')
    } finally {
      setIsUpdating(false)
    }
  }

  async function uploadCommunityBanner(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) return alert('Файл слишком большой (до 5 МБ)')
    try {
      setIsUpdating(true)
      const res = await api.uploadFile(file, token)
      setEditBannerUrl(res.url)
    } catch (err) {
      alert('Не удалось загрузить баннер')
    } finally {
      setIsUpdating(false)
    }
  }

  async function handleAcceptRules() {
    setIsAcceptingRules(true)
    try {
      await api.acceptRules(community!.id, token)
      reload()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsAcceptingRules(false)
    }
  }

  if (needsOnboarding) {
    return (
      <div className="cmu-layout" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-base)' }}>
        <div className="cmu-onboarding-card" style={{ maxWidth: 500, width: '100%', background: 'var(--bg-panel)', padding: 32, borderRadius: 16, textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,0.2)' }}>
          <Avatar name={community.name} url={community.avatarUrl} size={80} style={{ margin: '0 auto 16px' }} />
          <h2 style={{ fontSize: 24, marginBottom: 8, color: 'var(--text-bright)' }}>Добро пожаловать в {community.name}</h2>
          <p style={{ fontSize: 15, color: 'var(--text-muted)', marginBottom: 24 }}>Перед тем как начать общаться, пожалуйста, ознакомьтесь с правилами.</p>
          <div style={{ textAlign: 'left', background: 'var(--bg-input)', padding: 16, borderRadius: 8, maxHeight: 300, overflowY: 'auto', marginBottom: 24, color: 'var(--text-base)', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
            {community.rules || 'В этом сообществе нет особых правил.'}
          </div>
          <button className="fr-btn-primary" onClick={handleAcceptRules} disabled={isAcceptingRules} style={{ width: '100%', padding: '12px', fontSize: 16 }}>
            {isAcceptingRules ? 'Принимаем...' : 'Принять правила'}
          </button>
        </div>
      </div>
    )
  }

  if (isMobile) {
    return (
      <>
        <div className="cmm-layout">
          <header className="cmm-header" style={{
            backgroundImage: community.bannerUrl ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${community.bannerUrl})` : undefined,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            textShadow: community.bannerUrl ? '0 1px 2px rgba(0,0,0,0.8)' : undefined
          }}>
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
                      <button onClick={() => { setMenuOpen(false); setEditName(community.name); setEditDescription(community.description || ''); setEditAvatarUrl(community.avatarUrl || null); setEditBannerUrl(community.bannerUrl || null); setEditOnboardingEnabled(community.onboardingEnabled || false); setEditRules(community.rules || ''); setSettingsTab('general'); setSettingsOpen(true); }}>
                        <Icon name="gear" size={16} /> Настройки
                      </button>
                    )}
                    <button className="fr-menu-danger" onClick={leaveCommunity}>
                      <Icon name="close" size={16} /> Выйти из сообщества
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
            <div className="cmu-set-field" style={{ marginTop: 12 }}>
              <label className="cmu-set-label">МАКСИМУМ ИСПОЛЬЗОВАНИЙ</label>
              <select className="cmu-set-input" value={inviteMaxUses} onChange={e => setInviteMaxUses(Number(e.target.value))}>
                <option value={0}>Без ограничений</option>
                <option value={1}>1 использование</option>
                <option value={5}>5 использований</option>
                <option value={10}>10 использований</option>
                <option value={25}>25 использований</option>
                <option value={50}>50 использований</option>
                <option value={100}>100 использований</option>
              </select>
            </div>
            <div className="cmu-set-field">
              <label className="cmu-set-label">ИСТЕКАЕТ ЧЕРЕЗ</label>
              <select className="cmu-set-input" value={inviteExpiresIn} onChange={e => setInviteExpiresIn(Number(e.target.value))}>
                <option value={0}>Никогда</option>
                <option value={1800}>30 минут</option>
                <option value={3600}>1 час</option>
                <option value={21600}>6 часов</option>
                <option value={43200}>12 часов</option>
                <option value={86400}>24 часа</option>
                <option value={604800}>7 дней</option>
              </select>
            </div>
            <button type="button" className="fr-btn" onClick={() => generateInvite()} disabled={isGeneratingInvite} style={{ marginBottom: 16 }}>
              Сгенерировать новую ссылку
            </button>
            <div className="cmu-invite-code">
              <code>{inviteCode || 'генерируем…'}</code>
              <button className="cm-rp-btn primary" onClick={copyCode} disabled={!inviteCode}>
                {copied ? 'Скопировано ✓' : 'Копировать'}
              </button>
            </div>
          </Modal>
        )}
        {settingsOpen && (
          <Modal title="Настройки сообщества" onClose={() => setSettingsOpen(false)}>
            <form className="cmu-settings-form" onSubmit={handleUpdateCommunity}>
              <div className="cmu-settings-tabs">
                <button type="button" className={cx('cmu-settings-tab', settingsTab === 'general' && 'active')} onClick={() => setSettingsTab('general')}>
                  <Icon name="gear" size={16} />
                  <span>Общие</span>
                </button>
                <button type="button" className={cx('cmu-settings-tab', settingsTab === 'onboarding' && 'active')} onClick={() => setSettingsTab('onboarding')}>
                  <Icon name="friends" size={16} />
                  <span>Онбординг</span>
                </button>
              </div>
              
              {settingsTab === 'general' ? (
                <>
                  <div className="cmu-settings-preview-title">Предпросмотр карточки сообщества</div>
                  <div className="cmu-settings-preview">
                    <div className="cmu-srv" style={{
                      backgroundImage: editBannerUrl ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${editBannerUrl})` : undefined,
                      backgroundSize: 'cover',
                      backgroundPosition: 'center',
                      borderBottom: editBannerUrl ? 'none' : undefined,
                      textShadow: editBannerUrl ? '0 1px 2px rgba(0,0,0,0.8)' : undefined,
                      marginBottom: 0,
                      borderRadius: 0,
                      border: 'none'
                    }}>
                      <Avatar name={editName || community.name} url={editAvatarUrl} size={44} />
                      <div className="cmu-srv-meta" style={{ flex: 1 }}>
                        <div className="cmu-srv-name">{editName || community.name}</div>
                        <div className="cmu-srv-sub">
                          {community.members.length} {plural(community.members.length, 'участник', 'участника', 'участников')}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="cmu-set-header" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: 'var(--r-md)', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-bright)' }}>Аватар сообщества</span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupAvatarRef} onChange={uploadCommunityAvatar} />
                        <button type="button" className="fr-btn" disabled={isUpdating} onClick={() => groupAvatarRef.current?.click()}>Загрузить</button>
                        {editAvatarUrl && (
                          <button type="button" className="fr-btn-ghost" onClick={() => setEditAvatarUrl(null)}>Удалить</button>
                        )}
                      </div>
                    </div>
                    <div style={{ height: 1, background: 'var(--line)' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-bright)' }}>Баннер сообщества</span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupBannerRef} onChange={uploadCommunityBanner} />
                        <button type="button" className="fr-btn" disabled={isUpdating} onClick={() => groupBannerRef.current?.click()}>Загрузить</button>
                        {editBannerUrl && (
                          <button type="button" className="fr-btn-ghost" onClick={() => setEditBannerUrl(null)}>Удалить</button>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="cmu-set-field">
                    <label className="cmu-set-label">НАЗВАНИЕ СООБЩЕСТВА</label>
                    <input className="cmu-set-input" value={editName} onChange={e => setEditName(e.target.value)} required minLength={2} maxLength={50} />
                  </div>
                  <div className="cmu-set-field">
                    <label className="cmu-set-label">ОПИСАНИЕ (ОПЦИОНАЛЬНО)</label>
                    <textarea className="cmu-set-textarea" value={editDescription} onChange={e => setEditDescription(e.target.value)} maxLength={200} rows={3} />
                  </div>
                </>
              ) : (
                <>
                  <div className="cmu-set-field" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontWeight: 600, color: 'var(--text-bright)' }}>Включить Онбординг</div>
                      <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Новые участники должны будут принять правила сервера</div>
                    </div>
                    <input type="checkbox" checked={editOnboardingEnabled} onChange={e => setEditOnboardingEnabled(e.target.checked)} style={{ width: 20, height: 20 }} />
                  </div>
                  {editOnboardingEnabled && (
                    <div className="cmu-set-field" style={{ marginTop: 20 }}>
                      <label className="cmu-set-label">ПРАВИЛА СООБЩЕСТВА</label>
                      <textarea className="cmu-set-textarea" value={editRules} onChange={e => setEditRules(e.target.value)} rows={6} placeholder="1. Будьте вежливы..." />
                    </div>
                  )}
                </>
              )}
              <div className="cmu-set-footer">
                <button type="button" className="fr-btn" onClick={() => setSettingsOpen(false)}>Отмена</button>
                <button type="submit" className="fr-btn-primary" disabled={isUpdating || editName.trim().length < 2}>Сохранить</button>
              </div>
            </form>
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
        <div className="cmu-srv" style={{
          backgroundImage: community.bannerUrl ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${community.bannerUrl})` : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          borderBottom: community.bannerUrl ? 'none' : undefined,
          textShadow: community.bannerUrl ? '0 1px 2px rgba(0,0,0,0.8)' : undefined
        }}>
          <Avatar name={community.name} url={community.avatarUrl} size={44} />
          <div className="cmu-srv-meta">
            <div className="cmu-srv-name">{community.name}</div>
            <div className="cmu-srv-sub">
              {community.members.length} {plural(community.members.length, 'участник', 'участника', 'участников')}
            </div>
          </div>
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
                  {canManageCommunity && (
                    <button onClick={() => { setMenuOpen(false); setEditName(community.name); setEditDescription(community.description || ''); setEditAvatarUrl(community.avatarUrl || null); setEditBannerUrl(community.bannerUrl || null); setSettingsOpen(true); }}>
                      <Icon name="gear" size={16} /> Настройки
                    </button>
                  )}
                  <button className="fr-menu-danger" onClick={leaveCommunity}>
                    <Icon name="close" size={16} /> Выйти из сообщества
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
        <div className="cmu-set-field" style={{ marginTop: 12 }}>
          <label className="cmu-set-label">МАКСИМУМ ИСПОЛЬЗОВАНИЙ</label>
          <select className="cmu-set-input" value={inviteMaxUses} onChange={e => setInviteMaxUses(Number(e.target.value))}>
            <option value={0}>Без ограничений</option>
            <option value={1}>1 использование</option>
            <option value={5}>5 использований</option>
            <option value={10}>10 использований</option>
            <option value={25}>25 использований</option>
            <option value={50}>50 использований</option>
            <option value={100}>100 использований</option>
          </select>
        </div>
        <div className="cmu-set-field">
          <label className="cmu-set-label">ИСТЕКАЕТ ЧЕРЕЗ</label>
          <select className="cmu-set-input" value={inviteExpiresIn} onChange={e => setInviteExpiresIn(Number(e.target.value))}>
            <option value={0}>Никогда</option>
            <option value={1800}>30 минут</option>
            <option value={3600}>1 час</option>
            <option value={21600}>6 часов</option>
            <option value={43200}>12 часов</option>
            <option value={86400}>24 часа</option>
            <option value={604800}>7 дней</option>
          </select>
        </div>
        <button type="button" className="fr-btn" onClick={() => generateInvite()} disabled={isGeneratingInvite} style={{ marginBottom: 16 }}>
          Сгенерировать новую ссылку
        </button>
        <div className="cmu-invite-code">
          <code>{inviteCode || 'генерируем…'}</code>
          <button className="cm-rp-btn primary" onClick={copyCode} disabled={!inviteCode}>
            {copied ? 'Скопировано ✓' : 'Копировать'}
          </button>
        </div>
      </Modal>
    )}
    {settingsOpen && (
      <Modal title="Настройки сообщества" onClose={() => setSettingsOpen(false)}>
        <form className="cmu-settings-form" onSubmit={handleUpdateCommunity}>
          <div className="cmu-settings-tabs">
            <button type="button" className={cx('cmu-settings-tab', settingsTab === 'general' && 'active')} onClick={() => setSettingsTab('general')}>
              <Icon name="gear" size={16} />
              <span>Общие</span>
            </button>
            <button type="button" className={cx('cmu-settings-tab', settingsTab === 'onboarding' && 'active')} onClick={() => setSettingsTab('onboarding')}>
              <Icon name="friends" size={16} />
              <span>Онбординг</span>
            </button>
          </div>
          
          {settingsTab === 'general' ? (
            <>
              <div className="cmu-settings-preview-title">Предпросмотр карточки сообщества</div>
              <div className="cmu-settings-preview">
                <div className="cmu-srv" style={{
                  backgroundImage: editBannerUrl ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${editBannerUrl})` : undefined,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                  borderBottom: editBannerUrl ? 'none' : undefined,
                  textShadow: editBannerUrl ? '0 1px 2px rgba(0,0,0,0.8)' : undefined,
                  marginBottom: 0,
                  borderRadius: 0,
                  border: 'none'
                }}>
                  <Avatar name={editName || community.name} url={editAvatarUrl} size={44} />
                  <div className="cmu-srv-meta" style={{ flex: 1 }}>
                    <div className="cmu-srv-name">{editName || community.name}</div>
                    <div className="cmu-srv-sub">
                      {community.members.length} {plural(community.members.length, 'участник', 'участника', 'участников')}
                    </div>
                  </div>
                </div>
              </div>

              <div className="cmu-set-header" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: 'var(--r-md)', padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-bright)' }}>Аватар сообщества</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupAvatarRef} onChange={uploadCommunityAvatar} />
                    <button type="button" className="fr-btn" disabled={isUpdating} onClick={() => groupAvatarRef.current?.click()}>Загрузить</button>
                    {editAvatarUrl && (
                      <button type="button" className="fr-btn-ghost" onClick={() => setEditAvatarUrl(null)}>Удалить</button>
                    )}
                  </div>
                </div>
                <div style={{ height: 1, background: 'var(--line)' }} />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-bright)' }}>Баннер сообщества</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupBannerRef} onChange={uploadCommunityBanner} />
                    <button type="button" className="fr-btn" disabled={isUpdating} onClick={() => groupBannerRef.current?.click()}>Загрузить</button>
                    {editBannerUrl && (
                      <button type="button" className="fr-btn-ghost" onClick={() => setEditBannerUrl(null)}>Удалить</button>
                    )}
                  </div>
                </div>
              </div>

              <div className="cmu-set-field">
                <label className="cmu-set-label">НАЗВАНИЕ СООБЩЕСТВА</label>
                <input className="cmu-set-input" value={editName} onChange={e => setEditName(e.target.value)} required minLength={2} maxLength={50} />
              </div>
              <div className="cmu-set-field">
                <label className="cmu-set-label">ОПИСАНИЕ (ОПЦИОНАЛЬНО)</label>
                <textarea className="cmu-set-textarea" value={editDescription} onChange={e => setEditDescription(e.target.value)} maxLength={200} rows={3} />
              </div>
            </>
          ) : (
            <>
              <div className="cmu-set-field" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontWeight: 600, color: 'var(--text-bright)' }}>Включить Онбординг</div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Новые участники должны будут принять правила сервера</div>
                </div>
                <input type="checkbox" checked={editOnboardingEnabled} onChange={e => setEditOnboardingEnabled(e.target.checked)} style={{ width: 20, height: 20 }} />
              </div>
              {editOnboardingEnabled && (
                <div className="cmu-set-field" style={{ marginTop: 20 }}>
                  <label className="cmu-set-label">ПРАВИЛА СООБЩЕСТВА</label>
                  <textarea className="cmu-set-textarea" value={editRules} onChange={e => setEditRules(e.target.value)} rows={6} placeholder="1. Будьте вежливы..." />
                </div>
              )}
            </>
          )}
          <div className="cmu-set-footer">
            <button type="button" className="fr-btn" onClick={() => setSettingsOpen(false)}>Отмена</button>
            <button type="submit" className="fr-btn-primary" disabled={isUpdating || editName.trim().length < 2}>Сохранить</button>
          </div>
        </form>
      </Modal>
    )}
    </>
  )
}

import { useEffect, useState, useRef, Suspense, type ChangeEvent, type FormEvent } from 'react'
import { NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import Modal from '../../components/ui/Modal'
import { Icon } from '../../components/ui/Icon'
import { cx } from '../../lib/ui'
import { api, fileUrl } from '../../lib/api'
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
  const location = useLocation()
  const isMobile = useIsMobile()
  const { servers, reload, reloadServers } = useAppData()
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
  const [uploadingMedia, setUploadingMedia] = useState<'avatar' | 'banner' | null>(null)
  const [isAcceptingRules, setIsAcceptingRules] = useState(false)
  const groupAvatarRef = useRef<HTMLInputElement>(null)
  const groupBannerRef = useRef<HTMLInputElement>(null)
  const mobileTabsRef = useRef<HTMLElement | null>(null)
  const [tabsScrollState, setTabsScrollState] = useState({ canScrollPrev: false, canScrollNext: false })

  const community = servers.find((s) => s.id === id)

  useEffect(() => {
    if (!isMobile) {
      setTabsScrollState({ canScrollPrev: false, canScrollNext: false })
      return
    }

    const el = mobileTabsRef.current
    if (!el) return

    const sync = () => {
      const activeTab = el.querySelector<HTMLElement>('.cmm-tab.active')
      if (activeTab) {
        const bounds = el.getBoundingClientRect()
        const activeBounds = activeTab.getBoundingClientRect()
        const activeLeft = activeTab.offsetLeft - el.offsetLeft
        if (activeBounds.left < bounds.left) {
          el.scrollLeft = Math.max(0, activeLeft - 4)
        } else if (activeBounds.right > bounds.right) {
          el.scrollLeft = activeLeft + activeTab.offsetWidth - el.clientWidth + 4
        }
      }
      updateMobileTabsState()
    }

    sync()

    const frame = window.requestAnimationFrame(sync)

    const onScroll = () => updateMobileTabsState()
    const onResize = () => sync()
    const actionsHost = document.getElementById('community-mobile-actions')
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => sync())
        : null

    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onResize)
    resizeObserver?.observe(el)
    if (el.parentElement) resizeObserver?.observe(el.parentElement)
    if (actionsHost) resizeObserver?.observe(actionsHost)

    return () => {
      window.cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onResize)
      resizeObserver?.disconnect()
    }
  }, [isMobile, location.pathname, community])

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

  const activeCommunity = community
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
  function updateMobileTabsState() {
    const el = mobileTabsRef.current
    if (!el) return
    const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth)
    const nextState = {
      canScrollPrev: el.scrollLeft > 6,
      canScrollNext: el.scrollLeft < maxScrollLeft - 6,
    }
    setTabsScrollState((current) =>
      current.canScrollPrev === nextState.canScrollPrev && current.canScrollNext === nextState.canScrollNext
        ? current
        : nextState,
    )
  }

  function scrollMobileTabs(direction: 'prev' | 'next') {
    const el = mobileTabsRef.current
    if (!el) return
    const tabs = Array.from(el.querySelectorAll<HTMLElement>('.cmm-tab'))
    const currentLeft = el.scrollLeft
    const currentRight = currentLeft + el.clientWidth
    const tabLeft = (tab: HTMLElement) => tab.offsetLeft - el.offsetLeft
    const hiddenTab = direction === 'next'
      ? tabs.find((tab) => tabLeft(tab) + tab.offsetWidth > currentRight + 4)
      : [...tabs].reverse().find((tab) => tabLeft(tab) < currentLeft - 4)

    if (!hiddenTab) return

    const targetLeft = direction === 'next'
      ? tabLeft(hiddenTab) + hiddenTab.offsetWidth - el.clientWidth + 4
      : tabLeft(hiddenTab) - 4

    el.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' })

    window.requestAnimationFrame(() => updateMobileTabsState())
    window.setTimeout(() => updateMobileTabsState(), 240)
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
      await reloadServers()
      setSettingsOpen(false)
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsUpdating(false)
    }
  }

  async function uploadCommunityAvatar(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      input.value = ''
      return alert('Файл слишком большой (до 5 МБ)')
    }
    try {
      setUploadingMedia('avatar')
      const res = await api.uploadFile(file, token)
      setEditAvatarUrl(res.url)
    } catch (err) {
      alert('Не удалось загрузить аватар')
    } finally {
      setUploadingMedia(null)
      input.value = ''
    }
  }

  async function uploadCommunityBanner(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      input.value = ''
      return alert('Файл слишком большой (до 5 МБ)')
    }
    try {
      setUploadingMedia('banner')
      const res = await api.uploadFile(file, token)
      setEditBannerUrl(res.url)
    } catch (err) {
      alert('Не удалось загрузить баннер')
    } finally {
      setUploadingMedia(null)
      input.value = ''
    }
  }

  async function handleAcceptRules() {
    setIsAcceptingRules(true)
    try {
      await api.acceptRules(community!.id, token)
      await reloadServers()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsAcceptingRules(false)
    }
  }

  function openSettings() {
    setMenuOpen(false)
    setEditName(activeCommunity.name)
    setEditDescription(activeCommunity.description || '')
    setEditAvatarUrl(activeCommunity.avatarUrl || null)
    setEditBannerUrl(activeCommunity.bannerUrl || null)
    setEditOnboardingEnabled(activeCommunity.onboardingEnabled || false)
    setEditRules(activeCommunity.rules || '')
    setSettingsTab('general')
    setSettingsOpen(true)
  }

  function renderSettingsModal() {
    return (
      <Modal title="Настройки сообщества" onClose={() => setSettingsOpen(false)} width={560} className="cmu-settings-modal">
        <form className="cmu-settings-form" onSubmit={handleUpdateCommunity}>
          <div className="cmu-settings-tabs" role="tablist" aria-label="Разделы настроек">
            <button
              type="button"
              role="tab"
              aria-selected={settingsTab === 'general'}
              className={cx('cmu-settings-tab', settingsTab === 'general' && 'active')}
              onClick={() => setSettingsTab('general')}
            >
              <Icon name="gear" size={17} />
              <span>Общие</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={settingsTab === 'onboarding'}
              className={cx('cmu-settings-tab', settingsTab === 'onboarding' && 'active')}
              onClick={() => setSettingsTab('onboarding')}
            >
              <Icon name="friends" size={17} />
              <span>Онбординг</span>
            </button>
          </div>

          {settingsTab === 'general' ? (
            <div className="cmu-settings-pane">
              <div className="cmu-settings-section-head">
                <div>
                  <h3>Карточка сообщества</h3>
                  <p>Так сообщество увидят участники.</p>
                </div>
                <span>Предпросмотр</span>
              </div>

              <div className="cmu-settings-preview">
                <div
                  className={cx('cmu-settings-preview-cover', !editBannerUrl && 'empty')}
                  style={{ backgroundImage: editBannerUrl ? `linear-gradient(180deg, rgba(8, 9, 15, 0.04), rgba(8, 9, 15, 0.72)), url(${fileUrl(editBannerUrl)})` : undefined }}
                >
                  {!editBannerUrl && <Icon name="image" size={24} />}
                </div>
                <div className="cmu-settings-preview-info">
                  <Avatar name={editName || activeCommunity.name} url={editAvatarUrl} size={58} />
                  <div>
                    <div className="cmu-settings-preview-name">{editName || activeCommunity.name}</div>
                    <div className="cmu-settings-preview-members">
                      <i /> {activeCommunity.members.length} {plural(activeCommunity.members.length, 'участник', 'участника', 'участников')}
                    </div>
                  </div>
                </div>
              </div>

              <div className="cmu-media-grid">
                <div className="cmu-media-card">
                  <div className="cmu-media-card-head">
                    <div className="cmu-media-thumb avatar">
                      <Avatar name={editName || activeCommunity.name} url={editAvatarUrl} size={42} />
                    </div>
                    <div>
                      <b>Аватар</b>
                      <span>PNG, JPG или WebP · до 5 МБ</span>
                    </div>
                  </div>
                  <div className="cmu-media-actions">
                    <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupAvatarRef} onChange={uploadCommunityAvatar} />
                    <button type="button" className="cmu-media-action" disabled={isUpdating || uploadingMedia !== null} onClick={() => groupAvatarRef.current?.click()}>
                      <Icon name="image" size={16} /> {uploadingMedia === 'avatar' ? 'Загрузка…' : editAvatarUrl ? 'Заменить' : 'Загрузить'}
                    </button>
                    {editAvatarUrl && (
                      <button type="button" className="cmu-media-action danger" onClick={() => setEditAvatarUrl(null)} aria-label="Удалить аватар">
                        <Icon name="trash" size={16} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="cmu-media-card">
                  <div className="cmu-media-card-head">
                    <div
                      className={cx('cmu-media-thumb', 'banner', !editBannerUrl && 'empty')}
                      style={{ backgroundImage: editBannerUrl ? `url(${fileUrl(editBannerUrl)})` : undefined }}
                    >
                      {!editBannerUrl && <Icon name="image" size={20} />}
                    </div>
                    <div>
                      <b>Обложка</b>
                      <span>Лучше всего 1200 × 400 px</span>
                    </div>
                  </div>
                  <div className="cmu-media-actions">
                    <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupBannerRef} onChange={uploadCommunityBanner} />
                    <button type="button" className="cmu-media-action" disabled={isUpdating || uploadingMedia !== null} onClick={() => groupBannerRef.current?.click()}>
                      <Icon name="image" size={16} /> {uploadingMedia === 'banner' ? 'Загрузка…' : editBannerUrl ? 'Заменить' : 'Загрузить'}
                    </button>
                    {editBannerUrl && (
                      <button type="button" className="cmu-media-action danger" onClick={() => setEditBannerUrl(null)} aria-label="Удалить обложку">
                        <Icon name="trash" size={16} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="cmu-set-field">
                <label className="cmu-set-label" htmlFor="community-name">
                  <span>Название сообщества</span>
                  <small>{editName.length}/50</small>
                </label>
                <input id="community-name" className="cmu-set-input" value={editName} onChange={e => setEditName(e.target.value)} required minLength={2} maxLength={50} placeholder="Например, Команда мечты" />
              </div>
              <div className="cmu-set-field">
                <label className="cmu-set-label" htmlFor="community-description">
                  <span>Описание <em>необязательно</em></span>
                  <small>{editDescription.length}/200</small>
                </label>
                <textarea id="community-description" className="cmu-set-textarea" value={editDescription} onChange={e => setEditDescription(e.target.value)} maxLength={200} rows={3} placeholder="Расскажите, для кого это сообщество и что здесь происходит" />
              </div>
            </div>
          ) : (
            <div className="cmu-settings-pane">
              <div className="cmu-settings-section-head">
                <div>
                  <h3>Знакомство с сообществом</h3>
                  <p>Покажите правила новым участникам до входа.</p>
                </div>
              </div>
              <label className="cmu-onboarding-card">
                <span className="cmu-onboarding-icon"><Icon name="shield" size={22} /></span>
                <span className="cmu-onboarding-copy">
                  <b>Проверка правил при входе</b>
                  <span>Новые участники должны подтвердить правила сообщества.</span>
                </span>
                <input type="checkbox" checked={editOnboardingEnabled} onChange={e => setEditOnboardingEnabled(e.target.checked)} />
                <i />
              </label>
              {editOnboardingEnabled && (
                <div className="cmu-set-field cmu-rules-field">
                  <label className="cmu-set-label" htmlFor="community-rules"><span>Правила сообщества</span></label>
                  <textarea id="community-rules" className="cmu-set-textarea" value={editRules} onChange={e => setEditRules(e.target.value)} rows={7} placeholder={'1. Будьте вежливы\n2. Не публикуйте спам\n3. Уважайте личные границы'} />
                </div>
              )}
            </div>
          )}

          <div className="cmu-set-footer">
            <button type="button" className="fr-btn" onClick={() => setSettingsOpen(false)}>Отмена</button>
            <button type="submit" className="fr-btn-primary" disabled={isUpdating || uploadingMedia !== null || editName.trim().length < 2}>
              {isUpdating ? 'Сохраняем…' : uploadingMedia ? 'Загружаем файл…' : 'Сохранить изменения'}
            </button>
          </div>
        </form>
      </Modal>
    )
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
          <div className="cmm-topbar">
            <header className="cmm-header" style={{
            backgroundImage: community.bannerUrl ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${fileUrl(community.bannerUrl)})` : undefined,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            textShadow: community.bannerUrl ? '0 1px 2px rgba(0,0,0,0.8)' : undefined
          }}>
            <button className="cmm-back" onClick={() => nav('/communities')} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
            <Avatar name={community.name} url={community.avatarUrl} size={30} />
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
                      <button onClick={openSettings}>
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
            <div className="cmm-tabs-row">
              <div className="cmm-tabs-rail">
                <button
                  type="button"
                  className="cmm-tabs-arrow prev"
                  onClick={() => scrollMobileTabs('prev')}
                  disabled={!tabsScrollState.canScrollPrev}
                  aria-label="Показать предыдущие вкладки"
                >
                  <Icon name="chevron-left" size={16} />
                </button>
                <nav ref={mobileTabsRef} className="cmm-tabs">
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
                <button
                  type="button"
                  className="cmm-tabs-arrow next"
                  onClick={() => scrollMobileTabs('next')}
                  disabled={!tabsScrollState.canScrollNext}
                  aria-label="Показать следующие вкладки"
                >
                  <Icon name="chevron-right" size={16} />
                </button>
              </div>
              <div id="community-mobile-actions" className="cmm-actions-slot" />
            </div>
          </div>
          <div className="cmm-body">
            <Suspense fallback={<div className="center">Загрузка…</div>}>
              <Outlet context={community} />
            </Suspense>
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
        {settingsOpen && renderSettingsModal()}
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
          backgroundImage: community.bannerUrl ? `linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.8)), url(${fileUrl(community.bannerUrl)})` : undefined,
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
                    <button onClick={openSettings}>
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
        <Suspense fallback={<div className="center">Загрузка…</div>}>
          <Outlet context={community} />
        </Suspense>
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
    {settingsOpen && renderSettingsModal()}
    </>
  )
}

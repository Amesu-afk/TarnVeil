import { useEffect, useState, useRef, useCallback, Suspense, type ChangeEvent, type FormEvent } from 'react'
import { NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import ExpandableAvatar from '../../components/ui/ExpandableAvatar'
import AvatarCropModal, { type ImageFitMode } from '../../components/AvatarCropModal'
import Modal from '../../components/ui/Modal'
import InviteModal from '../../components/ui/InviteModal'
import { Icon } from '../../components/ui/Icon'
import { confirmDialog, notifyDialog, promptDialog, reportErrorDialog } from '../../components/ui/Dialogs'
import { cx, copyText } from '../../lib/ui'
import { api, appOrigin, fileUrl } from '../../lib/net/api'
import { useAppCtx } from '../../app/AppContext'
import { useAppData } from '../../app/AppData'
import { useIsMobile } from '../../hooks/useIsMobile'
import { plural } from '../../lib/format'
import { MAX_IMAGE_UPLOAD_BYTES, MAX_IMAGE_UPLOAD_MB, imageTooLargeMessage } from '../../lib/uploadLimits'
import { communityHubPath } from '../../lib/communityNavigation'
import type { CommunityTab } from '../../lib/communityList'
import CommunitySidebar from './CommunitySidebar'
import CreateFlows from '../../shell/CreateFlows'
import './community.css'
import './community.mobile.css'

type CommunityMediaKind = 'avatar' | 'banner'

// Внутренние экраны используют общий список сообществ. Редактор можно открыть
// отдельно поверх главного экрана, не создавая ещё одну оболочку страницы.
export default function CommunityLayout({ settingsOnlyFor, onSettingsClose }: { settingsOnlyFor?: string; onSettingsClose?: () => void } = {}) {
  const { id: routeId = '' } = useParams()
  const id = settingsOnlyFor || routeId
  const nav = useNavigate()
  const location = useLocation()
  const isMobile = useIsMobile()
  const { servers, reloadServers } = useAppData()
  const { token, user } = useAppCtx()
  const [menuOpen, setMenuOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsSeeded = useRef(false)
  const [sidebarTab, setSidebarTab] = useState<CommunityTab>('all')
  const [sidebarQuery, setSidebarQuery] = useState('')
  const [joinOpen, setJoinOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [editAvatarUrl, setEditAvatarUrl] = useState<string | null>(null)
  const [editBannerUrl, setEditBannerUrl] = useState<string | null>(null)
  const [editBannerFit, setEditBannerFit] = useState<ImageFitMode>('contain')
  const [editOnboardingEnabled, setEditOnboardingEnabled] = useState(false)
  const [editIsDiscoverable, setEditIsDiscoverable] = useState(true)
  const [editRules, setEditRules] = useState('')
  const [settingsTab, setSettingsTab] = useState<'general' | 'onboarding' | 'webhooks'>('general')
  const [isUpdating, setIsUpdating] = useState(false)
  const [uploadingMedia, setUploadingMedia] = useState<CommunityMediaKind | null>(null)
  const [preparingMedia, setPreparingMedia] = useState<CommunityMediaKind | null>(null)
  const [mediaCrop, setMediaCrop] = useState<{ kind: CommunityMediaKind; file: File } | null>(null)
  const [mediaSourceFiles, setMediaSourceFiles] = useState<Partial<Record<CommunityMediaKind, File>>>({})
  const [isAcceptingRules, setIsAcceptingRules] = useState(false)
  const groupAvatarRef = useRef<HTMLInputElement>(null)
  const groupBannerRef = useRef<HTMLInputElement>(null)
  const mobileTabsRef = useRef<HTMLElement | null>(null)
  const [tabsScrollState, setTabsScrollState] = useState({ canScrollPrev: false, canScrollNext: false })

  // Вебхуки (вкладка настроек): список, форма создания и одноразовый токен.
  const [webhooks, setWebhooks] = useState<{ id: string; name: string; avatarUrl?: string | null; discussionId: string; discussionTitle: string }[] | null>(null)
  const [webhookDiscussions, setWebhookDiscussions] = useState<{ id: string; title: string }[]>([])
  const [webhookName, setWebhookName] = useState('')
  const [webhookDiscussionId, setWebhookDiscussionId] = useState('')
  const [webhookBusy, setWebhookBusy] = useState(false)
  const [webhookError, setWebhookError] = useState('')
  const [freshWebhook, setFreshWebhook] = useState<{ id: string; name: string; token: string } | null>(null)
  const [webhookCopied, setWebhookCopied] = useState<'token' | 'curl' | null>(null)
  // Редактирование существующего вебхука: имя, аватар, обсуждение и перенос
  // в другое сообщество (токен при этом не меняется).
  const [editingWebhook, setEditingWebhook] = useState<{ id: string; name: string; avatarUrl: string | null; discussionId: string; serverId: string } | null>(null)
  const [editWebhookName, setEditWebhookName] = useState('')
  const [editWebhookAvatar, setEditWebhookAvatar] = useState<string | null>(null)
  const [editWebhookServerId, setEditWebhookServerId] = useState('')
  const [editWebhookDiscussionId, setEditWebhookDiscussionId] = useState('')
  const [editWebhookDiscussions, setEditWebhookDiscussions] = useState<{ id: string; title: string }[]>([])
  const [editWebhookBusy, setEditWebhookBusy] = useState(false)
  const [editWebhookError, setEditWebhookError] = useState('')
  const webhookAvatarInput = useRef<HTMLInputElement>(null)

  // Показывать ли стрелки прокрутки у мобильных вкладок. Объявлено ЗДЕСЬ, а не ниже
  // по файлу: эффект прокрутки вызывает эту функцию, а она стояла после раннего
  // выхода «сообщество не найдено» и работала только за счёт всплытия объявлений —
  // достаточно было один раз заменить function на const, и вкладки падали бы на
  // ровном месте. Читает только ref и сеттер, поэтому зависимостей нет и ссылка
  // стабильна: эффект от неё не пересоздаётся.
  const updateMobileTabsState = useCallback(() => {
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
  }, [])

  const community = servers.find((s) => s.id === id)

  // Данные вкладки грузим лениво: до открытия «Вебхуков» лишних запросов нет.
  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'webhooks' || !community) return
    let cancelled = false
    setWebhookError('')
    void Promise.all([
      api.listWebhooks(community.id, token),
      api.listDiscussions(community.id, token),
    ])
      .then(([hooks, discs]) => {
        if (cancelled) return
        setWebhooks(hooks.webhooks ?? [])
        const list = ((discs.discussions ?? []) as { id: string; title: string }[]).map((d) => ({ id: d.id, title: d.title }))
        setWebhookDiscussions(list)
        setWebhookDiscussionId((prev) => prev || list[0]?.id || '')
      })
      .catch((error) => {
        if (!cancelled) setWebhookError(error instanceof Error ? error.message : 'Не удалось загрузить вебхуки')
      })
    return () => {
      cancelled = true
    }
  }, [settingsOpen, settingsTab, community, token])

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
        const activeLeft = el.scrollLeft + activeBounds.left - bounds.left
        if (activeBounds.left < bounds.left) {
          el.scrollTo({ left: Math.max(0, activeLeft - 4), behavior: 'instant' })
        } else if (activeBounds.right > bounds.right) {
          el.scrollTo({ left: activeLeft + activeTab.offsetWidth - el.clientWidth + 4, behavior: 'instant' })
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
  }, [isMobile, location.pathname, community, updateMobileTabsState])

  useEffect(() => {
    if (!community || (settingsOnlyFor ? settingsSeeded.current : new URLSearchParams(location.search).get('settings') !== 'general')) return
    const role = community.members.find((member) => member.id === user.id)?.role
    const canManage = community.ownerId === user.id || !!user.isAdmin || role === 'admin'
    if (canManage) {
      settingsSeeded.current = true
      setEditName(community.name)
      setEditDescription(community.description || '')
      setEditAvatarUrl(community.avatarUrl || null)
      setEditBannerUrl(community.bannerUrl || null)
      setEditBannerFit(community.bannerFit || 'contain')
      setEditOnboardingEnabled(community.onboardingEnabled || false)
      setEditIsDiscoverable(community.isDiscoverable !== false)
      setEditRules(community.rules || '')
      setMediaCrop(null)
      setMediaSourceFiles({})
      setSettingsTab('general')
      setSettingsOpen(true)
    } else if (settingsOnlyFor) {
      onSettingsClose?.()
    }
    if (!settingsOnlyFor) void nav(location.pathname, { replace: true })
  }, [community, location.pathname, location.search, nav, user.id, user.isAdmin, settingsOnlyFor, onSettingsClose])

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
  const myRole = community.myRole ?? community.members.find((member) => member.id === user.id)?.role
  const myRulesAccepted = community.members.find((member) => member.id === user.id)?.rulesAccepted
  const isOwner = community.ownerId === user.id
  const canManageCommunity = isOwner || !!user.isAdmin || myRole === 'admin' || myRole === 'owner'
  const needsOnboarding = community.onboardingEnabled && myRole !== 'owner' && myRole !== 'admin' && myRole !== 'moderator' && myRulesAccepted === false

  const sections = [
    { to: base, label: 'Обзор', icon: 'home', end: true },
    { to: `${base}/discussions`, label: 'Текстовые каналы', icon: 'chat', end: false },
    { to: `${base}/voice`, label: 'Голосовые', icon: 'headphones', end: false },
    { to: `${base}/members`, label: 'Участники', icon: 'friends', end: false },
  ]
  if (canManageCommunity) {
    sections.push({ to: `${base}/audit`, label: 'Журнал', icon: 'shield', end: false })
  }
  function scrollMobileTabs(direction: 'prev' | 'next') {
    const el = mobileTabsRef.current
    if (!el) return
    const tabs = Array.from(el.querySelectorAll<HTMLElement>('.cmm-tab'))
    const currentLeft = el.scrollLeft
    const currentRight = currentLeft + el.clientWidth
    const tabLeft = (tab: HTMLElement) => el.scrollLeft + tab.getBoundingClientRect().left - el.getBoundingClientRect().left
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

  function invite() {
    setMenuOpen(false)
    setInviteOpen(true)
  }
  async function deleteCommunity() {
    setMenuOpen(false)
    const conf = await promptDialog({
      title: 'Удалить сообщество?',
      message: `Чтобы удалить сообщество, введите его название: ${community!.name}`,
      label: 'Название сообщества',
      confirmLabel: 'Удалить',
      danger: true
    })
    if (conf !== community!.name) return
    try {
      await api.deleteServer(community!.id, token)
      void nav('/communities')
    } catch (err) {
      reportErrorDialog(err)
    }
  }
  
  async function leaveCommunity() {
    setMenuOpen(false)
    if (!(await confirmDialog({ title: 'Выйти из сообщества?', message: community!.name, confirmLabel: 'Выйти' }))) return
    try {
      await api.removeServerMember(community!.id, user.id, token)
      void nav('/communities')
    } catch (err) {
      reportErrorDialog(err)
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
        bannerFit: editBannerFit,
        onboardingEnabled: editOnboardingEnabled,
        isDiscoverable: editIsDiscoverable,
        rules: editRules
      }, token)
      await reloadServers()
      closeSettings()
    } catch (err) {
      reportErrorDialog(err)
    } finally {
      setIsUpdating(false)
    }
  }

  function pickCommunityMedia(e: ChangeEvent<HTMLInputElement>, kind: CommunityMediaKind) {
    const input = e.currentTarget
    const file = e.target.files?.[0]
    input.value = ''
    if (!file) return
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      return notifyDialog(imageTooLargeMessage)
    }
    setMediaSourceFiles((current) => ({ ...current, [kind]: file }))
    setMediaCrop({ kind, file })
  }

  async function uploadCommunityMedia(file: File, fit?: ImageFitMode) {
    const kind = mediaCrop?.kind
    if (!kind) return
    setMediaCrop(null)
    try {
      setUploadingMedia(kind)
      const res = await api.uploadFile(file, token)
      if (kind === 'avatar') setEditAvatarUrl(res.url)
      else {
        setEditBannerUrl(res.url)
        if (fit) setEditBannerFit(fit)
      }
    } catch {
      notifyDialog(kind === 'avatar' ? 'Не удалось загрузить аватар' : 'Не удалось загрузить обложку')
    } finally {
      setUploadingMedia(null)
    }
  }

  async function editCommunityMedia(kind: CommunityMediaKind) {
    const sourceFile = mediaSourceFiles[kind]
    if (sourceFile) {
      setMediaCrop({ kind, file: sourceFile })
      return
    }

    const currentUrl = kind === 'avatar' ? editAvatarUrl : editBannerUrl
    if (!currentUrl || preparingMedia) return
    setPreparingMedia(kind)
    try {
      const response = await fetch(fileUrl(currentUrl))
      if (!response.ok) throw new Error('download failed')
      const blob = await response.blob()
      const file = new File([blob], kind === 'avatar' ? 'community-avatar.webp' : 'community-cover.webp', {
        type: blob.type || 'image/webp',
      })
      setMediaSourceFiles((current) => ({ ...current, [kind]: file }))
      setMediaCrop({ kind, file })
    } catch {
      notifyDialog('Не удалось открыть изображение для редактирования')
    } finally {
      setPreparingMedia(null)
    }
  }

  async function handleAcceptRules() {
    setIsAcceptingRules(true)
    try {
      await api.acceptRules(community!.id, token)
      await reloadServers()
    } catch (err) {
      reportErrorDialog(err)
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
    setEditBannerFit(activeCommunity.bannerFit || 'contain')
    setEditOnboardingEnabled(activeCommunity.onboardingEnabled || false)
    setEditIsDiscoverable(activeCommunity.isDiscoverable !== false)
    setEditRules(activeCommunity.rules || '')
    setMediaCrop(null)
    setMediaSourceFiles({})
    setSettingsTab('general')
    setSettingsOpen(true)
  }

  async function createWebhook() {
    if (!community) return
    const name = webhookName.trim()
    if (!name || !webhookDiscussionId) return
    setWebhookError('')
    setWebhookBusy(true)
    try {
      const created = await api.createWebhook(community.id, token, { name, discussionId: webhookDiscussionId })
      setFreshWebhook({ id: created.id, name: created.name, token: created.token })
      setWebhookCopied(null)
      setWebhookName('')
      setWebhooks((prev) => [
        ...(prev ?? []),
        { id: created.id, name: created.name, avatarUrl: created.avatarUrl ?? null, discussionId: created.discussionId, discussionTitle: created.discussionTitle },
      ])
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : 'Не удалось создать вебхук')
    } finally {
      setWebhookBusy(false)
    }
  }

  async function revokeWebhook(webhookId: string) {
    if (!community) return
    if (!(await confirmDialog({ title: 'Отозвать вебхук?', message: 'Посты останутся, отправка прекратится.', confirmLabel: 'Отозвать' }))) return
    setWebhookError('')
    try {
      await api.revokeWebhook(community.id, webhookId, token)
      setWebhooks((prev) => (prev ?? []).filter((w) => w.id !== webhookId))
      setFreshWebhook((prev) => (prev?.id === webhookId ? null : prev))
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : 'Не удалось отозвать вебхук')
    }
  }

  function webhookCurl(id: string, hookToken: string): string {
    return `curl -X POST ${appOrigin()}/api/v1/webhooks/${id}/${hookToken} -H "Content-Type: application/json" -d '{"content":"Привет из внешнего сервиса","embed":{"title":"Заголовок","description":"Текст карточки","color":"#a998ff"}}'`
  }

  async function copyWebhook(value: string, kind: 'token' | 'curl') {
    if (await copyText(value)) setWebhookCopied(kind)
  }

  function canManageCommunityInList(c: (typeof servers)[number]): boolean {
    return c.ownerId === user.id || !!user.isAdmin || c.myRole === 'owner' || c.myRole === 'admin'
  }

  async function loadWebhookDiscussions(serverId: string, keepId?: string) {
    const discs = await api.listDiscussions(serverId, token)
    const list = ((discs.discussions ?? []) as { id: string; title: string }[]).map((d) => ({ id: d.id, title: d.title }))
    setEditWebhookDiscussions(list)
    setEditWebhookDiscussionId(
      keepId && list.some((d) => d.id === keepId) ? keepId : (list[0]?.id ?? '')
    )
  }

  function startEditWebhook(w: { id: string; name: string; avatarUrl?: string | null; discussionId: string }) {
    if (!community) return
    setEditingWebhook({
      id: w.id,
      name: w.name,
      avatarUrl: w.avatarUrl ?? null,
      discussionId: w.discussionId,
      serverId: community.id,
    })
    setEditWebhookName(w.name)
    setEditWebhookAvatar(w.avatarUrl ?? null)
    setEditWebhookServerId(community.id)
    setEditWebhookError('')
    void loadWebhookDiscussions(community.id, w.discussionId).catch((error) => {
      setEditWebhookError(error instanceof Error ? error.message : 'Не удалось загрузить обсуждения')
    })
  }

  async function changeEditWebhookCommunity(serverId: string) {
    setEditWebhookServerId(serverId)
    setEditWebhookError('')
    try {
      await loadWebhookDiscussions(serverId)
    } catch (error) {
      setEditWebhookError(error instanceof Error ? error.message : 'Не удалось загрузить обсуждения')
    }
  }

  async function uploadEditWebhookAvatar(file: File | undefined) {
    if (!file) return
    setEditWebhookBusy(true)
    setEditWebhookError('')
    try {
      const uploaded = await api.uploadFile(file, token)
      setEditWebhookAvatar(uploaded.url)
    } catch (error) {
      setEditWebhookError(error instanceof Error ? error.message : 'Не удалось загрузить аватар')
    } finally {
      setEditWebhookBusy(false)
    }
  }

  async function saveEditWebhook() {
    if (!editingWebhook || !community) return
    const name = editWebhookName.trim()
    if (!name || !editWebhookDiscussionId) return
    setEditWebhookBusy(true)
    setEditWebhookError('')
    try {
      const updated = await api.updateWebhook(editingWebhook.serverId, editingWebhook.id, token, {
        name,
        avatarUrl: editWebhookAvatar,
        discussionId: editWebhookDiscussionId,
        serverId: editWebhookServerId,
      })
      // Переехал в другое сообщество — из списка этого убираем; остальные поля обновляем.
      setWebhooks((prev) => {
        if (updated.serverId !== community.id) {
          return (prev ?? []).filter((w) => w.id !== editingWebhook.id)
        }
        return (prev ?? []).map((w) =>
          w.id === editingWebhook.id
            ? {
                id: w.id,
                name: updated.name,
                avatarUrl: updated.avatarUrl,
                discussionId: updated.discussionId,
                discussionTitle: updated.discussionTitle,
              }
            : w
        )
      })
      setEditingWebhook(null)
    } catch (error) {
      setEditWebhookError(error instanceof Error ? error.message : 'Не удалось сохранить вебхук')
    } finally {
      setEditWebhookBusy(false)
    }
  }

  function renderSettingsModal() {
    return (
      <>
      {!mediaCrop && (
      <Modal ariaLabel="Настройки сообщества" showCloseButton={false} onClose={closeSettings} width={560} className="cmu-settings-modal">
        <header className="cmu-settings-header">
          <h2 className="ui-modal-title">Настройки сообщества</h2>
          <button type="button" className="ui-modal-x" onClick={closeSettings} aria-label="Закрыть"><Icon name="close" size={18} /></button>
        </header>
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
            <button
              type="button"
              role="tab"
              aria-selected={settingsTab === 'webhooks'}
              className={cx('cmu-settings-tab', settingsTab === 'webhooks' && 'active')}
              onClick={() => setSettingsTab('webhooks')}
            >
              <Icon name="link" size={17} />
              <span>Вебхуки</span>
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
                <div className={cx('cmu-settings-preview-cover', !editBannerUrl && 'empty', editBannerUrl && `fit-${editBannerFit}`)}>
                  {editBannerUrl && (
                    <>
                      <div
                        className="cmu-settings-preview-backdrop"
                        aria-hidden="true"
                        style={{ backgroundImage: `url(${fileUrl(editBannerUrl)})` }}
                      />
                      <img className={cx('cmu-settings-preview-image', `fit-${editBannerFit}`)} src={fileUrl(editBannerUrl)} alt="" />
                    </>
                  )}
                  {!editBannerUrl && <Icon name="image" size={24} />}
                </div>
                <div className="cmu-settings-preview-info">
                  <Avatar name={editName || activeCommunity.name} url={editAvatarUrl} size={58} />
                  <div>
                    <div className="cmu-settings-preview-name">{editName || activeCommunity.name}</div>
                    <div className="cmu-settings-preview-members">
                      <i /> {activeCommunity.memberCount ?? activeCommunity.members.length}{' '}
                      {plural(activeCommunity.memberCount ?? activeCommunity.members.length, 'участник', 'участника', 'участников')}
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
                      <span>PNG, JPG или WebP · до {MAX_IMAGE_UPLOAD_MB} МБ</span>
                    </div>
                  </div>
                  <div className="cmu-media-actions">
                    <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupAvatarRef} onChange={(e) => pickCommunityMedia(e, 'avatar')} />
                    <button
                      type="button"
                      className="cmu-media-action"
                      disabled={isUpdating || uploadingMedia !== null || preparingMedia !== null}
                      onClick={() => editAvatarUrl ? void editCommunityMedia('avatar') : groupAvatarRef.current?.click()}
                    >
                      <Icon name={editAvatarUrl ? 'gear' : 'image'} size={16} />{' '}
                      {uploadingMedia === 'avatar' ? 'Загрузка…' : preparingMedia === 'avatar' ? 'Открываем…' : editAvatarUrl ? 'Настроить' : 'Загрузить'}
                    </button>
                    {editAvatarUrl && (
                      <button type="button" className="cmu-media-action compact" disabled={isUpdating || uploadingMedia !== null || preparingMedia !== null} onClick={() => groupAvatarRef.current?.click()} aria-label="Выбрать другой аватар" title="Выбрать другой файл">
                        <Icon name="image" size={16} />
                      </button>
                    )}
                    {editAvatarUrl && (
                      <button type="button" className="cmu-media-action danger" onClick={() => {
                        setEditAvatarUrl(null)
                        setMediaSourceFiles((current) => ({ ...current, avatar: undefined }))
                      }} aria-label="Удалить аватар">
                        <Icon name="trash" size={16} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="cmu-media-card">
                  <div className="cmu-media-card-head">
                    <div
                      className={cx('cmu-media-thumb', 'banner', !editBannerUrl && 'empty', editBannerUrl && `fit-${editBannerFit}`)}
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
                    <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupBannerRef} onChange={(e) => pickCommunityMedia(e, 'banner')} />
                    <button
                      type="button"
                      className="cmu-media-action"
                      disabled={isUpdating || uploadingMedia !== null || preparingMedia !== null}
                      onClick={() => editBannerUrl ? void editCommunityMedia('banner') : groupBannerRef.current?.click()}
                    >
                      <Icon name={editBannerUrl ? 'gear' : 'image'} size={16} />{' '}
                      {uploadingMedia === 'banner' ? 'Загрузка…' : preparingMedia === 'banner' ? 'Открываем…' : editBannerUrl ? 'Настроить' : 'Загрузить'}
                    </button>
                    {editBannerUrl && (
                      <button type="button" className="cmu-media-action compact" disabled={isUpdating || uploadingMedia !== null || preparingMedia !== null} onClick={() => groupBannerRef.current?.click()} aria-label="Выбрать другую обложку" title="Выбрать другой файл">
                        <Icon name="image" size={16} />
                      </button>
                    )}
                    {editBannerUrl && (
                      <button type="button" className="cmu-media-action danger" onClick={() => {
                        setEditBannerUrl(null)
                        setEditBannerFit('contain')
                        setMediaSourceFiles((current) => ({ ...current, banner: undefined }))
                      }} aria-label="Удалить обложку">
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
              {/* Открытость: то же поле isDiscoverable, что сервер видит в /search/global.
                  По умолчанию включено — сообщество ищется глобально и вступает в один клик;
                  снял галочку — снова закрытое, вход только по коду приглашения. */}
              <label className="cmu-onboarding-card">
                <span className="cmu-onboarding-icon"><Icon name="search" size={22} /></span>
                <span className="cmu-onboarding-copy">
                  <b>Открытое сообщество</b>
                  <span>Видно в глобальном поиске; вступают в один клик, без кода приглашения.</span>
                </span>
                <input type="checkbox" checked={editIsDiscoverable} onChange={e => setEditIsDiscoverable(e.target.checked)} />
                <i />
              </label>
            </div>
          ) : settingsTab === 'onboarding' ? (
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
          ) : null}

          {settingsTab === 'webhooks' && (
            <div
              className="cmu-settings-pane"
              onKeyDown={(e) => {
                // Форма обёртки сохраняет сообщество по Enter — на вкладке вебхуков
                // Enter не должен молча сохранять карточку сообщества.
                if (e.key === 'Enter') e.preventDefault()
              }}
            >
              <div className="cmu-settings-section-head">
                <div>
                  <h3>Вебхуки</h3>
                  <p>Внешние сервисы публикуют посты в выбранное обсуждение от имени бота.</p>
                </div>
              </div>

              <div className="cmu-set-field">
                <label className="cmu-set-label" htmlFor="webhook-name">
                  <span>Имя бота</span>
                  <small>{webhookName.length}/80</small>
                </label>
                <input
                  id="webhook-name"
                  className="cmu-set-input"
                  value={webhookName}
                  onChange={(e) => setWebhookName(e.target.value)}
                  maxLength={80}
                  placeholder="Например, Объявления"
                />
              </div>

              <div className="cmu-set-field">
                <label className="cmu-set-label" htmlFor="webhook-discussion">
                  <span>Обсуждение</span>
                </label>
                <select
                  id="webhook-discussion"
                  className="cmu-set-input"
                  value={webhookDiscussionId}
                  onChange={(e) => setWebhookDiscussionId(e.target.value)}
                >
                  {webhookDiscussions.length === 0 && <option value="">Нет обсуждений</option>}
                  {webhookDiscussions.map((d) => (
                    <option key={d.id} value={d.id}>{d.title}</option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                className="fr-btn"
                disabled={webhookBusy || !webhookName.trim() || !webhookDiscussionId}
                onClick={() => void createWebhook()}
              >
                {webhookBusy ? 'Создаём…' : 'Создать вебхук'}
              </button>

              {webhookError && <div className="add-friend-msg">{webhookError}</div>}

              {freshWebhook && (
                <div className="cmu-webhook-token">
                  <b>Токен «{freshWebhook.name}» — сохраните его, второй раз он не покажется</b>
                  <code>{freshWebhook.token}</code>
                  <div className="cmu-webhook-token-actions">
                    <button
                      type="button"
                      className="cmu-media-action"
                      onClick={() => void copyWebhook(freshWebhook.token, 'token')}
                    >
                      {webhookCopied === 'token' ? 'Скопировано ✓' : 'Копировать токен'}
                    </button>
                    <button
                      type="button"
                      className="cmu-media-action"
                      onClick={() => void copyWebhook(webhookCurl(freshWebhook.id, freshWebhook.token), 'curl')}
                    >
                      {webhookCopied === 'curl' ? 'Скопировано ✓' : 'Копировать curl'}
                    </button>
                  </div>
                  <p className="settings-hint">
                    POST {appOrigin()}/api/v1/webhooks/{freshWebhook.id}/{freshWebhook.token}
                  </p>
                </div>
              )}

              <h4 className="cmu-webhook-list-title">Активные вебхуки</h4>
              {webhooks === null && <div className="settings-hint">Загрузка…</div>}
              {webhooks !== null && webhooks.length === 0 && (
                <div className="settings-hint">Пока нет вебхуков. Создайте первый — токен покажется один раз.</div>
              )}
              {webhooks !== null && webhooks.length > 0 && (
                <div className="admin-user-list">
                  {webhooks.map((w) => (
                    <div className="admin-user-row" key={w.id}>
                      <Avatar name={w.name} url={w.avatarUrl} size={28} />
                      <div className="au-meta">
                        <div className="au-name">{w.name}</div>
                        <div className="au-stats">публикует в «{w.discussionTitle}»</div>
                      </div>
                      <div className="cmu-webhook-row-actions">
                        <button type="button" className="ghost-btn small" onClick={() => startEditWebhook(w)}>
                          Изменить
                        </button>
                        <button type="button" className="ghost-btn small" onClick={() => void revokeWebhook(w.id)}>
                          Отозвать
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {editingWebhook && (
                <div className="cmu-webhook-edit">
                  <div className="cmu-settings-section-head">
                    <div>
                      <h3>Изменить «{editingWebhook.name}»</h3>
                      <p>Токен останется прежним — интеграцию перенастраивать не нужно.</p>
                    </div>
                  </div>

                  <div className="cmu-webhook-avatar-row">
                    <Avatar name={editWebhookName || editingWebhook.name} url={editWebhookAvatar} size={46} />
                    <div className="cmu-webhook-avatar-actions">
                      <input
                        type="file"
                        hidden
                        accept="image/png, image/jpeg, image/webp"
                        ref={webhookAvatarInput}
                        onChange={(e) => {
                          void uploadEditWebhookAvatar(e.target.files?.[0])
                          e.target.value = ''
                        }}
                      />
                      <button
                        type="button"
                        className="cmu-media-action"
                        disabled={editWebhookBusy}
                        onClick={() => webhookAvatarInput.current?.click()}
                      >
                        <Icon name="image" size={16} />
                        {editWebhookAvatar ? 'Заменить аватар' : 'Загрузить аватар'}
                      </button>
                      {editWebhookAvatar && (
                        <button
                          type="button"
                          className="cmu-media-action danger"
                          disabled={editWebhookBusy}
                          onClick={() => setEditWebhookAvatar(null)}
                        >
                          <Icon name="trash" size={16} />
                          Убрать
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="cmu-set-field">
                    <label className="cmu-set-label" htmlFor="webhook-edit-name">
                      <span>Имя бота</span>
                      <small>{editWebhookName.length}/80</small>
                    </label>
                    <input
                      id="webhook-edit-name"
                      className="cmu-set-input"
                      value={editWebhookName}
                      maxLength={80}
                      onChange={(e) => setEditWebhookName(e.target.value)}
                    />
                  </div>

                  <div className="cmu-set-field">
                    <label className="cmu-set-label" htmlFor="webhook-edit-server">
                      <span>Сообщество</span>
                    </label>
                    <select
                      id="webhook-edit-server"
                      className="cmu-set-input"
                      value={editWebhookServerId}
                      onChange={(e) => void changeEditWebhookCommunity(e.target.value)}
                    >
                      {servers.filter(canManageCommunityInList).map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>

                  <div className="cmu-set-field">
                    <label className="cmu-set-label" htmlFor="webhook-edit-discussion">
                      <span>Обсуждение</span>
                    </label>
                    <select
                      id="webhook-edit-discussion"
                      className="cmu-set-input"
                      value={editWebhookDiscussionId}
                      onChange={(e) => setEditWebhookDiscussionId(e.target.value)}
                    >
                      {editWebhookDiscussions.length === 0 && <option value="">Нет обсуждений</option>}
                      {editWebhookDiscussions.map((d) => (
                        <option key={d.id} value={d.id}>{d.title}</option>
                      ))}
                    </select>
                  </div>

                  {editWebhookError && <div className="add-friend-msg">{editWebhookError}</div>}

                  <div className="cmu-webhook-edit-actions">
                    <button
                      type="button"
                      className="fr-btn"
                      disabled={editWebhookBusy}
                      onClick={() => setEditingWebhook(null)}
                    >
                      Отмена
                    </button>
                    <button
                      type="button"
                      className="fr-btn-primary"
                      disabled={editWebhookBusy || !editWebhookName.trim() || !editWebhookDiscussionId}
                      onClick={() => void saveEditWebhook()}
                    >
                      {editWebhookBusy ? 'Сохраняем…' : 'Сохранить'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="cmu-set-footer">
            <button type="button" className="fr-btn" onClick={closeSettings}>Отмена</button>
            {settingsTab !== 'webhooks' && (
              <button type="submit" className="fr-btn-primary" disabled={isUpdating || uploadingMedia !== null || preparingMedia !== null || editName.trim().length < 2}>
                {isUpdating ? 'Сохраняем…' : uploadingMedia ? 'Загружаем файл…' : preparingMedia ? 'Открываем изображение…' : 'Сохранить изменения'}
              </button>
            )}
          </div>
        </form>
      </Modal>
      )}
      {mediaCrop && (
        <AvatarCropModal
          file={mediaCrop.file}
          mode={mediaCrop.kind}
          initialFit={mediaCrop.kind === 'banner' ? editBannerFit : undefined}
          onClose={() => setMediaCrop(null)}
          onApply={(file, fit) => void uploadCommunityMedia(file, fit)}
        />
      )}
      </>
    )
  }

  function closeSettings() {
    setSettingsOpen(false)
    onSettingsClose?.()
  }

  if (settingsOnlyFor) return settingsOpen ? renderSettingsModal() : null

  if (needsOnboarding) {
    return (
      <div className="cmu-layout" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-base)' }}>
        <div className="cmu-onboarding-card" style={{ maxWidth: 500, width: '100%', background: 'var(--bg-panel)', padding: 32, borderRadius: 16, textAlign: 'center', boxShadow: '0 8px 24px rgba(0,0,0,0.2)' }}>
          <ExpandableAvatar name={community.name} url={community.avatarUrl} size={80} style={{ margin: '0 auto 16px' }} />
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
            <header className="cmm-header">
            <button className="cmm-back" onClick={() => nav('/communities')} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
            <ExpandableAvatar name={community.name} url={community.avatarUrl} size={30} />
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
            {/* key={pathname} перезапускает fade при переходе между разделами сообщества */}
            <div className="subpage-fade" key={location.pathname}>
              <Suspense fallback={<div className="center route-loading">Загрузка…</div>}>
                <Outlet context={community} />
              </Suspense>
            </div>
          </div>
        </div>

        {inviteOpen && (
          <InviteModal
            serverId={community.id}
            memberIds={community.members.map((m) => m.id)}
            token={token}
            onClose={() => setInviteOpen(false)}
          />
        )}
        {settingsOpen && renderSettingsModal()}
      </>
    )
  }

  return (
    <>
    <div className="cmu-layout cmq-detail-layout">
      <aside className="cmu-nav cmq-detail-nav">
        <CommunitySidebar selectedId={community.id} tab={sidebarTab} query={sidebarQuery} onTabChange={setSidebarTab} onQueryChange={setSidebarQuery} onSelect={(selectedId) => { void nav(communityHubPath(selectedId)) }} onJoin={() => setJoinOpen(true)} onSettings={(selectedId) => { void nav(`/communities?community=${encodeURIComponent(selectedId)}&settings=general`) }} />
      </aside>
      <div className="cmu-body">
        <div className="subpage-fade" key={location.pathname}>
          <Suspense fallback={<div className="center route-loading">Загрузка…</div>}>
            <Outlet context={community} />
          </Suspense>
        </div>
      </div>
    </div>

    {inviteOpen && (
          <InviteModal
            serverId={community.id}
            memberIds={community.members.map((m) => m.id)}
            token={token}
            onClose={() => setInviteOpen(false)}
          />
        )}
    {settingsOpen && renderSettingsModal()}
    <CreateFlows flow={joinOpen ? 'join' : null} onClose={() => setJoinOpen(false)} />
    </>
  )
}

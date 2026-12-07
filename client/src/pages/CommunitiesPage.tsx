import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import { ProfileAvatar, ProfileName } from '../components/ui/UserProfile'
import InviteModal from '../components/ui/InviteModal'
import { Icon } from '../components/ui/Icon'
import { confirmDialog, promptDialog } from '../components/ui/Dialogs'
import Skeleton from '../components/ui/Skeleton'
import { cx } from '../lib/ui'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Community } from '../app/AppData'
import { useIsMobile } from '../hooks/useIsMobile'
import CreateFlows, { type CreateFlow } from '../shell/CreateFlows'
import MobileCommunities from './mobile/MobileCommunities'
import CommunityQuickDetails from './community/CommunityQuickDetails'
import { communityHubPath } from '../lib/communityNavigation'
import { communityList, type CommunityTab } from '../lib/communityList'
import { api } from '../lib/net/api'
import CommunitySidebar from './community/CommunitySidebar'
import './communities.css'
import './community/community.css'
import './communityQuick.css'

const CommunitySettingsEditor = lazy(() => import('./community/CommunityLayout'))

function savedSelection(userId: string): string {
  try {
    return localStorage.getItem(`community-quick:${userId}`) || ''
  } catch {
    return ''
  }
}

function DesktopCommunities() {
  const nav = useNavigate()
  const location = useLocation()
  const parameters = new URLSearchParams(location.search)
  const requestedId = parameters.get('community') || ''
  const focusDiscussions = parameters.get('section') === 'discussions'
  const requestedSettings = parameters.get('settings') === 'general'
  const { token, user } = useAppCtx()
  const data = useAppData()
  const { servers, favorites, nameOf, online, voiceState, dataReady } = data
  const [tab, setTab] = useState<CommunityTab>('all')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState(() => requestedId || savedSelection(user.id))
  const [flow, setFlow] = useState<CreateFlow | null>(null)
  const [inviteId, setInviteId] = useState<string | null>(null)
  const [rightOpen, setRightOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(requestedSettings)

  useEffect(() => {
    if (requestedSettings) setSettingsOpen(true)
  }, [requestedSettings, requestedId])

  useEffect(() => {
    if (!requestedId || requestedId === selectedId) return
    setSelectedId(requestedId)
    setTab('all')
    setQuery('')
    setRightOpen(false)
  }, [requestedId, selectedId])

  // Выбранное сообщество не меняется при обновлении presence/избранного. Если его
  // удалили или пользователь вышел, выбираем доступное после загрузки AppData.
  useEffect(() => {
    if (!dataReady || servers.some((s) => s.id === selectedId)) return
    if (requestedId && !servers.some((s) => s.id === requestedId)) return
    setSelectedId(servers.find((s) => favorites.has(s.id))?.id || servers[0]?.id || '')
  }, [dataReady, servers, favorites, selectedId, requestedId])

  useEffect(() => {
    if (!selectedId || !servers.some((s) => s.id === selectedId)) return
    try {
      localStorage.setItem(`community-quick:${user.id}`, selectedId)
    } catch {
      // Выбор продолжает работать, даже если браузер запретил локальное хранилище.
    }
  }, [selectedId, servers, user.id])

  const { search, shown, pinned, others } = communityList(servers, favorites, user.id, tab, query)
  const unavailable = dataReady && !!requestedId && !servers.some((s) => s.id === requestedId)
  const selected = unavailable ? null : shown.find((s) => s.id === selectedId) || pinned[0] || others[0] || null
  const inviteCommunity = servers.find((s) => s.id === inviteId)
  const canManageSelected = !!selected && (
    selected.ownerId === user.id ||
    !!user.isAdmin ||
    selected.myRole === 'owner' ||
    selected.myRole === 'admin'
  )

  function selectCommunity(id: string) {
    setSelectedId(id)
    setRightOpen(false)
    setSettingsOpen(false)
    void nav(communityHubPath(id), { replace: true })
  }

  function togglePin(community: Community) {
    // Поиск/фильтр могли временно показать другое сообщество. Зафиксируем его
    // перед перестановкой списка, чтобы закрепление не переключило центр.
    selectCommunity(community.id)
    data.toggleFavorite(community.id)
  }

  function closeSettings() {
    setSettingsOpen(false)
    if (requestedSettings) {
      const next = new URLSearchParams(location.search)
      next.delete('settings')
      void nav(`/communities?${next}`, { replace: true })
    }
  }

  async function reportError(error: unknown) {
    await confirmDialog({
      title: error instanceof Error ? error.message : 'Ошибка',
      confirmLabel: 'Понятно',
      cancelLabel: null
    })
  }

  async function leaveSelected() {
    if (!selected) return
    if (!(await confirmDialog({ title: 'Выйти из сообщества?', message: selected.name, confirmLabel: 'Выйти' }))) return
    try {
      await api.removeServerMember(selected.id, user.id, token)
      await data.reloadServers()
      void nav('/communities', { replace: true })
    } catch (error) { await reportError(error) }
  }

  async function deleteSelected() {
    if (!selected) return
    const typed = await promptDialog({
      title: 'Удалить сообщество?',
      message: `Чтобы удалить сообщество, введите его название: ${selected.name}`,
      label: 'Название сообщества',
      confirmLabel: 'Удалить',
      danger: true
    })
    if (typed !== selected.name) return
    try {
      await api.deleteServer(selected.id, token)
      await data.reloadServers()
      void nav('/communities', { replace: true })
    } catch (error) { await reportError(error) }
  }

  const sidebar = <CommunitySidebar selectedId={selected?.id || null} tab={tab} query={query} onTabChange={setTab} onQueryChange={setQuery} onSelect={selectCommunity} onJoin={() => setFlow('join')} onSettings={(id) => {
    // Шестерёнка в списке: сразу открываем настройки этого сообщества, не
    // переключая сначала центр. query-параметры — существующий путь CommunityLayout.
    setSelectedId(id)
    setRightOpen(false)
    setSettingsOpen(true)
    void nav(`/communities?community=${encodeURIComponent(id)}&settings=general`, { replace: true })
  }} />

  let right = undefined
  if (selected) {
    // Presence может включать чужие/приватные комнаты. Показываем голосовой статус
    // только для комнат, которые сервер разрешил увидеть в выбранном сообществе.
    const memberRooms = new Map<string, string>()
    selected.channels.filter((c) => c.type === 'voice').forEach((channel) => {
      (voiceState[channel.id] || []).forEach((member) => memberRooms.set(member.userId, channel.name))
    })
    const members = [...selected.members].sort((a, b) =>
      Number(memberRooms.has(b.id)) - Number(memberRooms.has(a.id)) ||
      Number(online.has(b.id)) - Number(online.has(a.id)) ||
      nameOf(a).localeCompare(nameOf(b), 'ru'),
    )
    right = (
      <div className="cmq-context" key={selected.id}>
        <section className="cmq-context-section">
          <h2>Участники <span>{selected.memberCount ?? selected.members.length}</span></h2>
          <div className="cmq-member-list">
            {members.slice(0, 8).map((member) => {
              const room = memberRooms.get(member.id)
              const isOnline = online.has(member.id)
              return (
                <div className="cmq-member" key={member.id}>
                  <ProfileAvatar user={member} size={34} online={isOnline} />
                  <div className="cmq-member-info">
                    <span data-i18n-skip><ProfileName user={member} className="cmq-member-name" /></span>
                    <span className={cx('cmq-member-status', (isOnline || room) && 'online')} title={room ? `В голосовой комнате «${room}»` : undefined}>
                      {room ? <><Icon name="headphones" size={12} />В голосовом</> : isOnline ? 'В сети' : 'Не в сети'}
                    </span>
                  </div>
                  {member.id === selected.ownerId && <Icon name="shield" size={13} className="cmq-member-owner" />}
                </div>
              )
            })}
          </div>
          <button type="button" className="cmq-link" onClick={() => nav(`/communities/${selected.id}/members`)}>Все участники<Icon name="chevron-right" size={14} /></button>
        </section>
        <section className="cmq-context-section">
          <h2>Быстрые действия</h2>
          <button type="button" className="cmq-context-action" onClick={() => setInviteId(selected.id)}><Icon name="user-plus" size={17} />Пригласить участника</button>
          <details className="cmq-management">
            <summary>Управление сообществом</summary>
            {selected.ownerId !== user.id && <button type="button" className="cmq-context-action danger" onClick={() => { void leaveSelected() }}><Icon name="leave" size={17} />Выйти из сообщества</button>}
            {canManageSelected && <button type="button" className="cmq-context-action danger" onClick={() => { void deleteSelected() }}><Icon name="close" size={17} />Удалить сообщество</button>}
          </details>
        </section>
      </div>
    )
  }

  return (
    <>
      <PageShell sidebar={sidebar} right={right} className="cmq-shell" centerClassName="cmq-center" rightOpen={rightOpen} onRightOpenChange={setRightOpen}>
        {!dataReady ? (
          <div className="cmq-empty" role="status" aria-label="Загрузка сообществ" style={{ display: 'grid', gap: 10, justifyItems: 'center' }}>
            <Skeleton width="55%" height={22} />
            <Skeleton width="80%" height={12} />
            <Skeleton width="40%" height={12} />
          </div>
        ) : selected ? (
          <CommunityQuickDetails
            key={selected.id}
            community={selected}
            pinned={favorites.has(selected.id)}
            onTogglePin={() => togglePin(selected)}
            onShowMembers={() => setRightOpen(true)}
            focusDiscussions={focusDiscussions}
          />
        ) : unavailable ? (
          <div className="cmq-empty">
            <h1>Сообщество не найдено</h1>
            <p>Вы не состоите в этом сообществе или оно было удалено.</p>
            <button type="button" className="cmq-button" onClick={() => nav('/communities', { replace: true })}>Все сообщества</button>
          </div>
        ) : servers.length === 0 ? (
          <div className="cmq-empty">
            <div className="cmq-empty-icon"><Icon name="communities" size={30} /></div>
            <h1>Здесь будут ваши сообщества</h1>
            <p>Создайте своё пространство для общения или присоединитесь по приглашению.</p>
            <div className="cmq-empty-actions">
              <button type="button" className="cmq-button primary" onClick={() => setFlow('community')}><Icon name="community-plus" size={17} />Создать сообщество</button>
              <button type="button" className="cmq-button" onClick={() => setFlow('join')}><Icon name="link" size={17} />Вступить по коду</button>
            </div>
          </div>
        ) : (
          <div className="cmq-empty">
            <h1>{search ? 'Ничего не найдено' : 'Нет сообществ в этом разделе'}</h1>
            <p>{search ? 'Попробуйте другое название сообщества.' : 'Переключитесь на полный список сообществ.'}</p>
            <button type="button" className="cmq-button" onClick={() => { setQuery(''); setTab('all') }}>Показать все сообщества</button>
          </div>
        )}
      </PageShell>
      <CreateFlows flow={flow} onClose={() => setFlow(null)} />
      {settingsOpen && selected && canManageSelected && <Suspense fallback={<div role="status">Загрузка…</div>}>
        <CommunitySettingsEditor key={selected.id} settingsOnlyFor={selected.id} onSettingsClose={closeSettings} />
      </Suspense>}
      {inviteCommunity && <InviteModal key={inviteCommunity.id} serverId={inviteCommunity.id} memberIds={inviteCommunity.members.map((m) => m.id)} token={token} onClose={() => setInviteId(null)} />}
    </>
  )
}

export default function CommunitiesPage() {
  const isMobile = useIsMobile()
  const { user } = useAppCtx()
  return isMobile ? <MobileCommunities /> : <DesktopCommunities key={user.id} />
}

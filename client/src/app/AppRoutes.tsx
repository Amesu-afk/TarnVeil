import { lazy, useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { AppProvider, type AppUser } from './AppContext'
import AppShell from './AppShell'
import HomePage from '../pages/HomePage'
import { onPushTap } from '../lib/net/push'

// HomePage грузится сразу (первый экран после входа), остальные страницы — по клику:
// раньше все 14 маршрутов уходили эагерли в стартовый бандл (см. память по оптимизации).
const FriendsPage = lazy(() => import('../pages/FriendsPage'))
const MessagesPage = lazy(() => import('../pages/MessagesPage'))
const DmPage = lazy(() => import('../pages/DmPage'))
const GroupDmPage = lazy(() => import('../pages/GroupDmPage'))
const CommunitiesPage = lazy(() => import('../pages/CommunitiesPage'))
const CommunityLayout = lazy(() => import('../pages/community/CommunityRouteLayout'))
const CommunityOverview = lazy(() => import('../pages/community/Overview'))
const CommunityDiscussions = lazy(() => import('../pages/community/Discussions'))
const CommunityThread = lazy(() => import('../pages/community/Thread'))
const CommunityVoice = lazy(() => import('../pages/community/Voice'))
const CommunityMembers = lazy(() => import('../pages/community/Members'))
const CommunityAudit = lazy(() => import('../pages/community/Audit'))
const AdminPage = lazy(() => import('../pages/AdminPage'))
const JoinPage = lazy(() => import('../pages/JoinPage'))
const QrApprovePage = lazy(() => import('../pages/QrApprovePage'))

function PushNavigation() {
  const navigate = useNavigate()

  useEffect(
    () =>
      onPushTap((data) => {
        const type = typeof data.type === 'string' ? data.type : ''
        const fromUserId = typeof data.fromUserId === 'string' ? data.fromUserId : ''
        const serverId = typeof data.serverId === 'string' ? data.serverId : ''
        const groupId = typeof data.groupId === 'string' ? data.groupId : ''
        const discussionId = typeof data.discussionId === 'string' ? data.discussionId : ''
        const thread = data.thread === 'secret' ? '?thread=secret' : ''
        if ((type === 'dm' || type === 'call') && fromUserId) void navigate(`/messages/${fromUserId}${thread}`)
        else if (type === 'group_dm' && groupId) void navigate(`/messages/group/${groupId}`)
        // Упоминание в обсуждении открывает саму ветку, а не общую страницу сообщества.
        else if (type === 'discussion_mention' && serverId && discussionId)
          void navigate(`/communities/${serverId}/discussions/${discussionId}`)
        else if ((type === 'mention' || type === 'discussion_mention' || type === 'event') && serverId)
          void navigate(`/communities/${serverId}`)
      }),
    [navigate]
  )

  return null
}

// Корень нового интерфейса: контекст приложения + маршруты.
// HashRouter — чтобы работало одинаково и в Electron (file://), и на VPS без серверных rewrite-правил.
export default function AppRoutes({
  token,
  user,
  onLogout,
  onUserUpdate,
  onTokenUpdate,
}: {
  token: string
  user: AppUser
  onLogout: () => void
  onUserUpdate: (user: AppUser) => void
  onTokenUpdate: (token: string) => void
}) {
  return (
    <AppProvider value={{ token, user, onLogout, onUserUpdate, onTokenUpdate }}>
      <HashRouter>
        <PushNavigation />
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/messages" element={<MessagesPage />} />
            <Route path="/messages/group/:groupId" element={<GroupDmPage />} />
            <Route path="/messages/:userId" element={<DmPage />} />
            <Route path="/friends" element={<FriendsPage />} />
            <Route path="/communities" element={<CommunitiesPage />} />
            <Route path="/communities/:id" element={<CommunityLayout />}>
              <Route index element={<CommunityOverview />} />
              <Route path="discussions" element={<CommunityDiscussions />} />
              <Route path="discussions/:discussionId" element={<CommunityThread />} />
              <Route path="voice" element={<CommunityVoice />} />
              <Route path="members" element={<CommunityMembers />} />
              <Route path="audit" element={<CommunityAudit />} />
            </Route>
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/join/:code" element={<JoinPage />} />
            <Route path="/qr" element={<QrApprovePage />} />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </AppProvider>
  )
}

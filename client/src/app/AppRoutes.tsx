import { lazy } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppProvider, type AppUser } from './AppContext'
import AppShell from './AppShell'
import HomePage from '../pages/HomePage'

// HomePage грузится сразу (первый экран после входа), остальные страницы — по клику:
// раньше все 14 маршрутов уходили эагерли в стартовый бандл (см. память по оптимизации).
const FriendsPage = lazy(() => import('../pages/FriendsPage'))
const MessagesPage = lazy(() => import('../pages/MessagesPage'))
const DmPage = lazy(() => import('../pages/DmPage'))
const GroupDmPage = lazy(() => import('../pages/GroupDmPage'))
const CommunitiesPage = lazy(() => import('../pages/CommunitiesPage'))
const CommunityLayout = lazy(() => import('../pages/community/CommunityLayout'))
const CommunityOverview = lazy(() => import('../pages/community/Overview'))
const CommunityDiscussions = lazy(() => import('../pages/community/Discussions'))
const CommunityThread = lazy(() => import('../pages/community/Thread'))
const CommunityVoice = lazy(() => import('../pages/community/Voice'))
const CommunityMembers = lazy(() => import('../pages/community/Members'))
const CommunityAudit = lazy(() => import('../pages/community/Audit'))
const AdminPage = lazy(() => import('../pages/AdminPage'))
const JoinPage = lazy(() => import('../pages/JoinPage'))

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
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </AppProvider>
  )
}

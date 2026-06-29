import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppProvider, type AppUser } from './AppContext'
import AppShell from './AppShell'
import HomePage from '../pages/HomePage'
import FriendsPage from '../pages/FriendsPage'
import MessagesPage from '../pages/MessagesPage'
import DmPage from '../pages/DmPage'
import GroupDmPage from '../pages/GroupDmPage'
import CommunitiesPage from '../pages/CommunitiesPage'
import CommunityLayout from '../pages/community/CommunityLayout'
import CommunityOverview from '../pages/community/Overview'
import CommunityDiscussions from '../pages/community/Discussions'
import CommunityThread from '../pages/community/Thread'
import CommunityVoice from '../pages/community/Voice'
import CommunityMembers from '../pages/community/Members'
import CommunityAudit from '../pages/community/Audit'
import AdminPage from '../pages/AdminPage'
import Chat from '../components/Chat'

// Корень нового интерфейса: контекст приложения + маршруты.
// HashRouter — чтобы работало одинаково и в Electron (file://), и на VPS без серверных rewrite-правил.
// Маршрут /legacy временно отдаёт старый рабочий Chat на время постраничной миграции.
export default function AppRoutes({
  token,
  user,
  onLogout,
  onUserUpdate,
}: {
  token: string
  user: AppUser
  onLogout: () => void
  onUserUpdate: (user: AppUser) => void
}) {
  return (
    <AppProvider value={{ token, user, onLogout, onUserUpdate }}>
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
          </Route>
          <Route
            path="/legacy"
            element={<Chat token={token} user={user} onLogout={onLogout} onUserUpdate={onUserUpdate} />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </AppProvider>
  )
}

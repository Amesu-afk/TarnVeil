import { lazy } from 'react'
import { Navigate, useLocation, useParams } from 'react-router-dom'
import { useIsMobile } from '../../hooks/useIsMobile'
import { communityHubPath } from '../../lib/communityNavigation'

const CommunityLayout = lazy(() => import('./CommunityLayout'))

export default function CommunityRouteLayout() {
  const { id = '' } = useParams()
  const location = useLocation()
  const isMobile = useIsMobile()
  const path = location.pathname.replace(/\/+$/, '')
  if (!isMobile) {
    if (path === `/communities/${id}/discussions`) return <Navigate to={communityHubPath(id, true)} replace />
    if (path === `/communities/${id}`) {
      const query = new URLSearchParams({ community: id })
      if (new URLSearchParams(location.search).get('settings') === 'general') query.set('settings', 'general')
      return <Navigate to={`/communities?${query}`} replace />
    }
  }
  return <CommunityLayout />
}

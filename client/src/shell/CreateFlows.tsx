import CreateGroupDmModal from '../pages/CreateGroupDmModal'
import NewMessageModal from './NewMessageModal'
import CreateCommunityModal from './CreateCommunityModal'
import JoinByLinkModal from './JoinByLinkModal'

// Какой из потоков «Создать» сейчас открыт (null — ни один).
export type CreateFlow = 'new-message' | 'group-dm' | 'community' | 'join'

// Единая точка, которая по выбранному пункту меню «Создать» показывает нужную модалку.
// Используется и десктопным TopNav, и мобильным MobileNav — чтобы не дублировать разводку.
export default function CreateFlows({ flow, onClose }: { flow: CreateFlow | null; onClose: () => void }) {
  if (flow === 'new-message') return <NewMessageModal onClose={onClose} />
  if (flow === 'group-dm') return <CreateGroupDmModal onClose={onClose} />
  if (flow === 'community') return <CreateCommunityModal onClose={onClose} />
  if (flow === 'join') return <JoinByLinkModal onClose={onClose} />
  return null
}

import Avatar from '../ui/Avatar'
import ExpandableAvatar from '../ui/ExpandableAvatar'
import { Icon } from '../ui/Icon'
import ChatMediaGallery, { type ChatMediaItem } from '../ChatMediaGallery'
import { cx } from '../../lib/ui'
import { formatTime, renderContent } from '../../lib/format'
import type { DMMessage, PersonUser } from '../../app/AppData'

// Правая панель диалога: собеседник, ник для друга, закреплённые сообщения,
// общие сообщества и материалы чата. Вынесена из DmPage; данные и действия
// остаются в странице и приходят пропсами.
export default function DmInfoPanel({
  peer,
  userId,
  peerName,
  statusLabel,
  isOnline,
  isFriend,
  nickname,
  onNicknameChange,
  pinnedMsgs,
  membersMap,
  nameOf,
  onScrollToMessage,
  onTogglePin,
  commonServers,
  onOpenServer,
  mediaItems,
  loadAllMedia,
  token
}: {
  peer: PersonUser
  userId: string
  peerName: string
  statusLabel: string
  isOnline: boolean
  isFriend: boolean
  nickname: string
  onNicknameChange: (value: string) => void
  pinnedMsgs: DMMessage[]
  membersMap: Map<string, { username: string; displayName?: string | null }>
  nameOf: (user: { username: string; displayName?: string | null }) => string
  onScrollToMessage: (id: string) => void
  onTogglePin: (message: DMMessage) => void
  commonServers: { id: string; name: string }[]
  onOpenServer: (id: string) => void
  mediaItems: DMMessage[]
  loadAllMedia: () => Promise<ChatMediaItem[]>
  token?: string
}) {
  return (
    <div>
      <div className="ms-info-head">
        <ExpandableAvatar name={peerName} url={peer.avatarUrl} size={64} online={isOnline} />
        <div className="ms-info-name">{peerName}</div>
        <div className={cx('ms-info-status', isOnline && 'online')}>
          {statusLabel}
        </div>
      </div>

      {isFriend && (
        <>
          <div className="ms-info-sec">Ник для друга</div>
          <input
            className="ms-info-nick"
            value={nickname}
            onChange={(e) => onNicknameChange(e.target.value)}
            placeholder="Как отображать этого друга"
            maxLength={32}
          />
          <div className="ms-info-hint">Видите только вы</div>
        </>
      )}

      {pinnedMsgs.length > 0 && (
        <>
          <div className="ms-info-sec">Закреплённые</div>
          <div className="ms-info-list">
            {pinnedMsgs.map((m) => (
              <div className="ms-pinned-item" key={m.id}>
                <Icon name="pin" size={14} />
                <div className="ms-pinned-body" onClick={() => onScrollToMessage(m.id)} title="Перейти к сообщению">
                  <div className="ms-pinned-text">
                    {m.content ? renderContent(m.content, membersMap) : (m.attachmentUrl ? `📎 ${m.attachmentName || 'вложение'}` : '')}
                  </div>
                  <div className="ms-pinned-meta">
                    {nameOf(m.sender)} · {formatTime(m.createdAt)}
                  </div>
                </div>
                <button className="ms-pinned-unpin" title="Открепить" onClick={() => onTogglePin(m)}>
                  <Icon name="close" size={13} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {commonServers.length > 0 && (
        <>
          <div className="ms-info-sec">Общие сообщества</div>
          <div className="ms-info-list">
            {commonServers.map((s) => (
              <button className="ms-common-server" key={s.id} onClick={() => onOpenServer(s.id)}>
                <Avatar name={s.name} size={28} />
                <span>{s.name}</span>
              </button>
            ))}
          </div>
        </>
      )}

      <div className="ms-info-sec">Материалы чата</div>
      <ChatMediaGallery
        conversationKey={`dm:${userId}`}
        items={mediaItems}
        loadAll={loadAllMedia}
        token={token}
      />
    </div>
  )
}

import { useNavigate } from 'react-router-dom'
import { useAppData, useLastSeenLabel } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import Skeleton from '../components/ui/Skeleton'
import { sortFriendsPinnedFirst } from '../lib/friendSort'

const QUICK_FRIENDS_LIMIT = 8

export default function HomeFriends({ onAddFriend }: { onAddFriend: () => void }) {
  const nav = useNavigate()
  const voice = useVoiceCtx()
  const lastSeenLabel = useLastSeenLabel()
  const { friends, favorites, online, nameOf, statusOf, unreadDms, dataReady } = useAppData()
  // Стабильная сортировка сохраняет закрепления и имена внутри каждой группы presence.
  const sortedFriends = sortFriendsPinnedFirst(friends, favorites, nameOf)
    .sort((a, b) => Number(online.has(b.id)) - Number(online.has(a.id)))

  return (
    <section aria-label="Друзья">
      <div className="hm-side-head">
        <h2>Друзья {dataReady && <span className="hm-side-count">{friends.length}</span>}</h2>
        <span className="hm-side-acts">
          <button className="hm-side-act" title="Добавить друга" onClick={onAddFriend}>
            <Icon name="user-plus" size={20} />
          </button>
          <button className="hm-side-act" title="Все друзья" onClick={() => nav('/friends')}>
            <Icon name="chevron-right" size={20} />
          </button>
        </span>
      </div>
      <div className="hm-side-list">
        {!dataReady && friends.length === 0 ? (
          <div className="hm-side-empty" role="status" aria-label="Загрузка друзей" style={{ display: 'grid', gap: 10 }}>
            <Skeleton width="80%" height={16} />
            <Skeleton width="60%" height={16} />
            <Skeleton width="70%" height={16} />
          </div>
        ) : friends.length === 0 ? (
          <div className="hm-side-empty">
            Друзей пока нет
            <button className="hm-side-more" onClick={onAddFriend}>Добавить друга</button>
          </div>
        ) : sortedFriends.slice(0, QUICK_FRIENDS_LIMIT).map((friend) => {
          const name = nameOf(friend)
          const isOnline = online.has(friend.id)
          const status = isOnline ? statusOf(friend.id) : null
          const unread = unreadDms[friend.id] || 0
          return (
            <div className="hm-side-row hm-side-friend" key={friend.id}>
              <button className="hm-side-friend-main" aria-label={`Написать: ${name}`} onClick={() => nav(`/messages/${friend.id}`)}>
                <Avatar name={name} url={friend.avatarUrl} size={34} online={isOnline} />
                <span className="hm-side-info">
                  <span className="hm-side-name" data-i18n-skip>{name}</span>
                  <span className="hm-side-sub" data-i18n-skip={status ? true : undefined}>
                    {status || (isOnline ? 'В сети' : lastSeenLabel(friend.id, friend.lastSeenAt))}
                  </span>
                </span>
                {unread > 0 && <span className="hm-side-badge" title="Непрочитанные сообщения">{unread > 99 ? '99+' : unread}</span>}
              </button>
              <button className="hm-side-call" title="Позвонить" aria-label={`Позвонить: ${name}`} onClick={() => voice.startCall(friend)}>
                <Icon name="phone" size={16} />
              </button>
            </div>
          )
        })}
      </div>
      {friends.length > QUICK_FRIENDS_LIMIT && (
        <button className="hm-side-more hm-side-all-friends" onClick={() => nav('/friends')}>Все друзья ›</button>
      )}
    </section>
  )
}

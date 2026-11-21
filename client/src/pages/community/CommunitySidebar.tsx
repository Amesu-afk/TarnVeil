import { useAppCtx } from '../../app/AppContext'
import { useAppData, type Community } from '../../app/AppData'
import Avatar from '../../components/ui/Avatar'
import { Icon } from '../../components/ui/Icon'
import { communityList, type CommunityTab } from '../../lib/communityList'
import { plural } from '../../lib/format'
import { cx } from '../../lib/ui'
import '../communities.css'
import '../communityQuick.css'

export default function CommunitySidebar({ selectedId, tab, query, onTabChange, onQueryChange, onSelect, onJoin, onSettings }: {
  selectedId: string | null
  tab: CommunityTab
  query: string
  onTabChange: (tab: CommunityTab) => void
  onQueryChange: (query: string) => void
  onSelect: (id: string) => void
  onJoin: () => void
  onSettings: (id: string) => void
}) {
  const { user } = useAppCtx()
  const { servers, favorites, unreadByServer, voiceState, dataReady } = useAppData()
  const { shown, pinned, others, counts } = communityList(servers, favorites, user.id, tab, query)

  function renderCommunity(community: Community) {
    const unread = unreadByServer[community.id] || 0
    const rooms = community.channels.filter((channel) => channel.type === 'voice')
    const occupants = new Set(rooms.flatMap((channel) => (voiceState[channel.id] || []).map((member) => member.userId))).size
    // Шестерёнка — только тем, кто действительно может открыть настройки:
    // владельцу, админу сообщества или глобальному админу. Роль берём из myRole:
    // в предпросмотре участников текущего человека может не быть (он вступил позже
    // первых двенадцати), и тогда права потерялись бы у админа большого сервера.
    const canManage =
      community.ownerId === user.id ||
      !!user.isAdmin ||
      community.myRole === 'owner' ||
      community.myRole === 'admin'
    return (
      <div className={cx('cmq-server-row', selectedId === community.id && 'active')} key={community.id}>
        <button type="button" className={cx('cmq-server', selectedId === community.id && 'active')} onClick={() => onSelect(community.id)} aria-pressed={selectedId === community.id} aria-label={`Выбрать сообщество ${community.name}`}>
          <Avatar name={community.name} url={community.avatarUrl} size={36} />
          <span className="cmq-server-info">
            <span className="cmq-server-name" data-i18n-skip title={community.name}>{community.name}</span>
            <span className="cmq-server-meta">{rooms.length} {plural(rooms.length, 'комната', 'комнаты', 'комнат')}{community.ownerId === user.id && <Icon name="shield" size={12} />}</span>
          </span>
          <span className="cmq-server-badges">
            {unread > 0 && <span className="cm-unread" aria-label={`Непрочитанных: ${unread}`}>{unread > 99 ? '99+' : unread}</span>}
            {occupants > 0 && <span className="cmq-voice-count" title={`${occupants} в голосовых комнатах`}><Icon name="headphones" size={12} />{occupants}</span>}
          </span>
        </button>
        {canManage && (
          <button
            type="button"
            className="cmq-server-gear"
            title="Настройки сообщества"
            aria-label={`Настройки сообщества ${community.name}`}
            onClick={() => onSettings(community.id)}
          >
            <Icon name="gear" size={15} />
          </button>
        )}
      </div>
    )
  }

  return <div className="cm-side cmq-side">
    <div className="cm-side-title">Сообщества</div>
    <nav className="cm-filters" aria-label="Фильтры сообществ">
      {([['all', 'Все', 'communities'], ['managed', 'Управляю', 'shield']] as const).map(([key, label, icon]) =>
        <button type="button" key={key} className={cx('cm-filter', tab === key && 'active')} onClick={() => onTabChange(key)} aria-pressed={tab === key}><Icon name={icon} size={17} /><span className="cm-filter-label">{label}</span><span className="cm-filter-count">{counts[key]}</span></button>,
      )}
    </nav>
    <label className="cm-search cmq-search"><Icon name="search" size={16} /><input type="search" value={query} onChange={(event) => onQueryChange(event.target.value)} placeholder="Найти сообщество" aria-label="Найти сообщество" /></label>
    <div className="cmq-server-list" aria-label="Мои сообщества">
      {pinned.length > 0 && <><div className="cmq-list-label"><Icon name="pin" size={13} />Закреплённые</div>{pinned.map(renderCommunity)}</>}
      {others.length > 0 && <><div className="cmq-list-label">{pinned.length ? 'Все сообщества' : 'Ваши сообщества'}</div>{others.map(renderCommunity)}</>}
      {dataReady && shown.length === 0 && servers.length > 0 && <p className="cmq-side-empty">Нет подходящих сообществ</p>}
    </div>
    <button type="button" className="cmq-side-join" onClick={onJoin}><Icon name="link" size={17} />Вступить по коду или ссылке</button>
  </div>
}

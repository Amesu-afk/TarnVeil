import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import { Icon } from '../components/ui/Icon'
import { formatAgo, formatEventWhen, renderPreview } from '../lib/format'
import { attachmentPreview } from '../lib/messagePreview'
import ConversationPreview from '../components/chat/ConversationPreview'
import { useAppData, useActiveEventReminders, type Announcement } from '../app/AppData'

// Сколько «непрочитанного» висит на колокольчике: входящие заявки в друзья +
// непрочитанные ЛС + новые сообщения в обсуждениях сообществ + непросмотренные объявления.
// Используется и для бейджа-счётчика у колокольчика, и для счётчика в шапке панели.
export function useNotifCount(): number {
  const {
    incoming,
    unreadDms,
    unreadSecretDms,
    unreadGroupDms,
    unreadDiscussions,
    unseenAnnouncementCount,
    unseenSecurityAlertCount,
  } =
    useAppData()
  const eventReminders = useActiveEventReminders()
  const unread = Object.values(unreadDms).reduce((a, b) => a + b, 0)
    + Object.values(unreadSecretDms).reduce((a, b) => a + b, 0)
    + Object.values(unreadGroupDms).reduce((a, b) => a + b, 0)
  const disc = Object.values(unreadDiscussions).reduce((a, d) => a + d.count, 0)
  return incoming.length + unread + disc + unseenAnnouncementCount + unseenSecurityAlertCount + eventReminders.length
}

// Содержимое панели уведомлений — общее для мобильной шторки и десктопного дропдауна.
// onClose вызывается при переходе по уведомлению (закрыть панель перед навигацией).
export function NotificationsList({ onClose }: { onClose: () => void }) {
  const nav = useNavigate()
  const {
    incoming,
    conversations,
    unreadDms,
    unreadSecretDms,
    groupDms,
    unreadGroupDms,
    unreadDiscussions,
    announcements,
    unseenAnnouncementCount,
    markAnnouncementsSeen,
    securityAlerts,
    unseenSecurityAlertCount,
    markSecurityAlertsSeen,
    dismissEventReminder,
    servers,
    nameOf,
    acceptRequest,
    declineRequest,
  } = useAppData()
  const eventReminders = useActiveEventReminders()
  const unreadConvos = conversations.filter((c) =>
    c.thread === 'secret' ? (unreadSecretDms[c.user.id] || 0) > 0 : (unreadDms[c.user.id] || 0) > 0
  )
  const unreadGroups = groupDms.filter((group) => (unreadGroupDms[group.id] || 0) > 0)
  const unreadDiscList = Object.entries(unreadDiscussions)
  const [openAnnouncement, setOpenAnnouncement] = useState<Announcement | null>(null)

  // Открыли панель — считаем видимые объявления просмотренными (гасим бейдж на колокольчике).
  useEffect(() => {
    if (unseenAnnouncementCount > 0) void markAnnouncementsSeen()
  }, [unseenAnnouncementCount, markAnnouncementsSeen])

  // То же самое для оповещений о входе: сам факт больше не «новый», но запись остаётся.
  useEffect(() => {
    if (unseenSecurityAlertCount > 0) void markSecurityAlertsSeen()
  }, [unseenSecurityAlertCount, markSecurityAlertsSeen])

  if (
    incoming.length === 0 &&
    unreadConvos.length === 0 &&
    unreadGroups.length === 0 &&
    unreadDiscList.length === 0 &&
    announcements.length === 0 &&
    securityAlerts.length === 0 &&
    eventReminders.length === 0
  ) {
    return <div className="nt-empty">Новых уведомлений нет</div>
  }

  function openDm(id: string, thread: 'main' | 'secret' = 'main') {
    onClose()
    void nav(`/messages/${id}${thread === 'secret' ? '?thread=secret' : ''}`)
  }
  function openDiscussion(serverId: string, discussionId: string) {
    onClose()
    void nav(`/communities/${serverId}/discussions/${discussionId}`)
  }
  function openGroup(id: string) {
    onClose()
    void nav(`/messages/group/${id}`)
  }

  return (
    <>
    <div className="nt-list">
      {eventReminders.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="clock" size={14} /> Скоро начнётся
          </div>
          {eventReminders.map((r) => (
            <button
              className="nt-item nt-item-btn"
              key={r.eventId}
              onClick={() => {
                dismissEventReminder(r.eventId)
                onClose()
                void nav(`/communities/${r.serverId}`)
              }}
            >
              <Avatar name={r.serverName} size={40} />
              <div className="nt-item-body">
                <div className="nt-item-name">{r.title}</div>
                <div className="nt-item-sub">
                  {formatEventWhen(r.startAt)} · {r.serverName}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {announcements.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="star" size={14} /> Что нового
          </div>
          {announcements.slice(0, 3).map((a) => (
            <button className="nt-item nt-item-btn nt-announce" key={a.id} onClick={() => setOpenAnnouncement(a)}>
              <div className="nt-item-body">
                <div className="nt-item-name">{a.title}</div>
                <div className="nt-announce-text">{a.body}</div>
                <div className="nt-announce-meta">{formatAgo(a.createdAt)}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {securityAlerts.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="shield" size={14} /> Безопасность
          </div>
          {securityAlerts.slice(0, 3).map((a) => (
            <div className="nt-item" key={a.id}>
              <div className="nt-item-body">
                <div className="nt-item-name">Вход в аккаунт</div>
                <div className="nt-announce-text">
                  {a.device}
                  {a.ip ? ` · ${a.ip}` : ''}
                  {'\n'}Это не вы? Смените пароль и завершите чужой сеанс: Настройки → Аккаунт.
                </div>
                <div className="nt-announce-meta">{formatAgo(a.createdAt)}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {incoming.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="user-plus" size={14} /> Заявки в друзья
          </div>
          {incoming.map((r) => (
            <div className="nt-item" key={r.id}>
              <Avatar name={nameOf(r.user)} url={r.user.avatarUrl} size={40} />
              <div className="nt-item-body">
                <div className="nt-item-name">{nameOf(r.user)}</div>
                <div className="nt-item-sub">хочет добавить вас в друзья</div>
              </div>
              <div className="nt-item-actions">
                <button className="nt-act decline" aria-label="Отклонить" onClick={() => declineRequest(r.id)}>
                  <Icon name="close" size={16} />
                </button>
                <button className="nt-act accept" aria-label="Принять" onClick={() => acceptRequest(r.id)}>
                  <Icon name="check" size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {unreadConvos.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="chat" size={14} /> Непрочитанные сообщения
          </div>
          {unreadConvos.map((c) => (
            <button className="nt-item nt-item-btn" key={`${c.thread}:${c.user.id}`} onClick={() => openDm(c.user.id, c.thread)}>
              <Avatar name={nameOf(c.user)} url={c.user.avatarUrl} size={40} />
              <div className="nt-item-body">
                <div className="nt-item-name">
                  {nameOf(c.user)}
                  {c.thread === 'secret' && <span className="nt-secret" title="Секретный чат"> 🔒</span>}
                </div>
                <div className="nt-item-sub">
                  <ConversationPreview convo={c} />
                </div>
              </div>
              <span className="nt-badge">
                {c.thread === 'secret' ? unreadSecretDms[c.user.id] : unreadDms[c.user.id]}
              </span>
            </button>
          ))}
        </div>
      )}

      {unreadGroups.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="group" size={14} /> Групповые чаты
          </div>
          {unreadGroups.map((group) => (
            <button className="nt-item nt-item-btn" key={group.id} onClick={() => openGroup(group.id)}>
              <Avatar name={group.name} size={40} />
              <div className="nt-item-body">
                <div className="nt-item-name">{group.name}</div>
                <div className="nt-item-sub">
                  {group.lastMessage
                    ? group.lastMessage.content
                      ? renderPreview(group.lastMessage.content, group.id)
                      : attachmentPreview(group.lastMessage) || 'Новое сообщение'
                    : 'Новое сообщение'}
                </div>
              </div>
              <span className="nt-badge">{unreadGroupDms[group.id]}</span>
            </button>
          ))}
        </div>
      )}

      {unreadDiscList.length > 0 && (
        <div className="nt-group">
          <div className="nt-group-title">
            <Icon name="communities" size={14} /> Текстовые каналы
          </div>
          {unreadDiscList.map(([id, d]) => {
            const srvName = servers.find((s) => s.id === d.serverId)?.name || 'Сообщество'
            return (
              <button className="nt-item nt-item-btn" key={id} onClick={() => openDiscussion(d.serverId, id)}>
                <Avatar name={srvName} size={40} />
                <div className="nt-item-body">
                  <div className="nt-item-name">{d.title}</div>
                  <div className="nt-item-sub">Новые сообщения · {srvName}</div>
                </div>
                <span className="nt-badge">{d.count}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>

    {/* portal обязателен: список живёт внутри .notif-menu (overflow-y: auto) под
        .topnav с backdrop-filter, а такой предок становится containing block'ом
        для position: fixed и обрезает модалку до размеров дропдауна. */}
    {openAnnouncement && (
      <Modal portal title={openAnnouncement.title} onClose={() => setOpenAnnouncement(null)} width={420}>
        <div className="nt-announce-modal-body">{openAnnouncement.body}</div>
        <div className="nt-announce-modal-meta">
          {openAnnouncement.createdBy} · {formatAgo(openAnnouncement.createdAt)}
        </div>
      </Modal>
    )}
    </>
  )
}

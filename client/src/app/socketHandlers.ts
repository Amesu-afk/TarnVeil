import type { Dispatch, SetStateAction } from 'react'
import type { Socket } from 'socket.io-client'
import { api } from '../lib/net/api'
import { decryptDmContent, getStatus as getE2eeStatus, isEncrypted } from '../lib/crypto/e2ee'
import { attachmentPreview } from '../lib/messagePreview'
import { playNotification } from '../lib/sounds'
import {
  appIsInFocus,
  desktopNotificationsAvailable,
  showDesktopToast,
} from '../lib/platform/desktopNotifications'
import type {
  Announcement,
  Community,
  Conversation,
  DMMessage,
  EventReminder,
  GroupDm,
  GroupDmMessage,
  MessageToast,
  NameOf,
  PersonUser,
  SecurityAlert,
  VoiceStateMember,
} from './AppData'

// Больше трёх плашек разом закрывают собой интерфейс, ради которого их и показывают.
const MAX_MESSAGE_TOASTS = 3

type Loader = (signal?: AbortSignal) => Promise<void>

// Состояние и загрузчики провайдера AppData, нужные сокетным обработчикам.
// Провайдер владеет состоянием; здесь только реакции на события сокета.
export interface AppSocketDeps {
  meId: string
  token: string
  activeDmRef: { current: string | null }
  activeGroupDmRef: { current: string | null }
  activeDiscussionRef: { current: string | null }
  blockedIdsRef: { current: Set<string> }
  nameOfRef: { current: NameOf }
  onLogoutRef: { current: () => void }
  setOnlineUsers: Dispatch<SetStateAction<PersonUser[]>>
  setLastSeenById: Dispatch<SetStateAction<Record<string, string>>>
  setVoiceState: Dispatch<SetStateAction<Record<string, VoiceStateMember[]>>>
  setFriends: Dispatch<SetStateAction<PersonUser[]>>
  setConversations: Dispatch<SetStateAction<Conversation[]>>
  setUnreadDms: Dispatch<SetStateAction<Record<string, number>>>
  setUnreadSecretDms: Dispatch<SetStateAction<Record<string, number>>>
  setMessageToasts: Dispatch<SetStateAction<MessageToast[]>>
  setGroupDms: Dispatch<SetStateAction<GroupDm[]>>
  setUnreadGroupDms: Dispatch<SetStateAction<Record<string, number>>>
  loadGroupDms: Loader
  setUnreadDiscussions: Dispatch<SetStateAction<Record<string, { serverId: string; title: string; count: number }>>>
  setServers: Dispatch<SetStateAction<Community[]>>
  loadServers: Loader
  setAnnouncements: Dispatch<SetStateAction<Announcement[]>>
  setSecurityAlerts: Dispatch<SetStateAction<SecurityAlert[]>>
  setEventReminders: Dispatch<SetStateAction<EventReminder[]>>
  loadFriends: Loader
  loadRequests: Loader
  loadBlocks: Loader
  loadConversations: Loader
  refetchFavorites: Loader
}

// Presence и голосовое состояние. Раньше жили в общем сокетном эффекте
// AppDataProvider; вынесены по доменам — провайдер только компонует регистрации.
export function registerPresenceHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { setOnlineUsers, setLastSeenById, setVoiceState, setFriends, setConversations } = deps

  // Presence — самый свежий источник статуса. Сохраняем его и в уже загруженных
  // карточках друзей/диалогов, чтобы статус не пропадал при следующем обновлении
  // списка online (особенно после сворачивания Android-приложения).
  // Пустой пересозданный массив раньше гарантировал ре-рендер всего приложения
  // на каждый presence-пакет; теперь состояние меняется только при реальной смене.
  const applyPresenceStatuses = (people: PersonUser[]) => {
    const liveById = new Map(people.map((person) => [person.id, person]))
    setFriends((prev) => {
      let changed = false
      const next = prev.map((friend) => {
        const live = liveById.get(friend.id)
        if (!live) return friend
        const statusText = live.statusText ?? null
        if ((friend.statusText ?? null) === statusText) return friend
        changed = true
        return { ...friend, statusText }
      })
      return changed ? next : prev
    })
    setConversations((prev) => {
      let changed = false
      const next = prev.map((conversation) => {
        const live = liveById.get(conversation.user.id)
        if (!live) return conversation
        const statusText = live.statusText ?? null
        if ((conversation.user.statusText ?? null) === statusText) return conversation
        changed = true
        return { ...conversation, user: { ...conversation.user, statusText } }
      })
      return changed ? next : prev
    })
  }
  const onPresence = (list: PersonUser[]) => {
    setOnlineUsers((prev) => {
      // Пакет presence повторяется при каждом реконнекте; не будим дерево,
      // если состав и статусы не изменились.
      if (
        prev.length === list.length &&
        prev.every((person, index) =>
          person.id === list[index].id &&
          (person.statusText ?? null) === (list[index].statusText ?? null)
        )
      ) return prev
      return list
    })
    applyPresenceStatuses(list)
  }
  // Дельта — обычный путь: полный список на каждый вход/выход больше не летит.
  const onPresenceDelta = (delta: { added?: PersonUser[]; removed?: string[]; updated?: PersonUser[] }) => {
    const added = delta?.added ?? []
    const updated = delta?.updated ?? []
    const removed = delta?.removed ?? []
    if (added.length === 0 && updated.length === 0 && removed.length === 0) return
    setOnlineUsers((prev) => {
      const byId = new Map(prev.map((person) => [person.id, person]))
      for (const id of removed) byId.delete(id)
      for (const person of [...added, ...updated]) byId.set(person.id, person)
      return Array.from(byId.values())
    })
    if (added.length > 0 || updated.length > 0) applyPresenceStatuses([...added, ...updated])
  }
  sock.on('presence', onPresence)
  sock.on('presence_delta', onPresenceDelta)
  const onPresenceLastSeen = (payload: { id?: string; lastSeenAt?: string }) => {
    const id = payload?.id
    const lastSeenAt = payload?.lastSeenAt
    if (!id || !lastSeenAt) return
    setLastSeenById((prev) => {
      const previous = prev[id]
      if (previous && new Date(previous).getTime() >= new Date(lastSeenAt).getTime()) return prev
      return { ...prev, [id]: lastSeenAt }
    })
  }
  sock.on('presence_last_seen', onPresenceLastSeen)
  sock.on('voice_state', (st: Record<string, VoiceStateMember[]>) => setVoiceState(st || {}))

  return () => {
    sock.off('presence', onPresence)
    sock.off('presence_delta', onPresenceDelta)
    sock.off('presence_last_seen', onPresenceLastSeen)
    sock.off('voice_state')
  }
}

// Личка: входящие и обновлённые сообщения, превью в списке диалогов,
// непрочитанное, плашки и звук; плюс удаление переписки.
export function registerDmHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { meId, token, activeDmRef, nameOfRef, setConversations, setUnreadDms, setUnreadSecretDms, setMessageToasts } = deps

  sock.on('dm_message', async (m: DMMessage) => {
    const other = m.senderId === meId ? m.recipient : m.sender
    if (!other) return
    const thread: 'main' | 'secret' = m.thread === 'secret' ? 'secret' : 'main'
    // содержимое может быть E2E-шифроблобом — расшифровываем для превью в списке диалогов
    // (у системных отметок вроде пропущенного звонка содержимого нет вовсе)
    const preview = m.kind === 'missed_call' ? '' : await decryptDmContent(other.id, m.content, thread)
    // Ключ активного диалога различает потоки: иначе секретный чат считался бы
    // открытым, пока открыт обычный с тем же собеседником.
    const conversationKey = thread === 'secret' ? `secret:${other.id}` : other.id
    // Read receipt only after the content was actually readable. A device without
    // the secret key must not clear the sender's unread state.
    if (m.senderId !== meId && activeDmRef.current === conversationKey) {
      let readable = !isEncrypted(m.content)
      if (!readable) {
        try {
          readable = (await getE2eeStatus(other.id, thread)) === 'active'
        } catch {
          readable = false
        }
      }
      if (readable) api.markRead(thread === 'secret' ? 'dm_secret' : 'dm', other.id, token).catch(() => {})
    }
    // поднимаем диалог наверх списка
    setConversations((prev) => [
      {
        user: other,
        thread,
        lastMessageId: m.id,
        lastContent: preview,
        lastKind: m.kind,
        lastAt: m.createdAt,
        lastAttachmentUrl: m.attachmentUrl,
        lastAttachmentName: m.attachmentName,
        lastAttachmentType: m.attachmentType,
      },
      ...prev.filter((c) => !(c.user.id === other.id && c.thread === thread)),
    ])
    // непрочитанное — только если сообщение не от меня и диалог не открыт
    if (m.senderId !== meId && activeDmRef.current !== conversationKey) {
      const bump = thread === 'secret' ? setUnreadSecretDms : setUnreadDms
      bump((prev) => ({ ...prev, [other.id]: (prev[other.id] || 0) + 1 }))
      if (m.kind !== 'missed_call') {
        // Секретный чат не показывает ни текст, ни имя файла в плашках: содержимое
        // не должно уходить в слой уведомлений даже на самом устройстве.
        const toastText = thread === 'secret' ? '🔒 Новое сообщение' : preview
        const text = thread === 'secret' ? toastText : preview || attachmentPreview(m) || 'Новое сообщение'
        if (!appIsInFocus() && desktopNotificationsAvailable()) {
          // Десктоп и приложения не видно — СВОЯ плашка отдельным окном поверх
          // остальных: с аватаркой, ответом и «прочитано», как в приложении.
          // thread едет вместе с данными: окно-плашка само ничего не шифрует,
          // ответ исполняет главное окно — и обязано знать, в какой поток.
          void showDesktopToast({
            id: m.id,
            userId: other.id,
            name: nameOfRef.current(other),
            avatarUrl: other.avatarUrl ?? null,
            text,
            thread,
          })
        } else if (!document.hidden) {
          // Плашка внутри приложения — только когда окно на виду. В скрытой вкладке её
          // показывать некому: пока до неё доберутся, сообщение успеет устареть.
          setMessageToasts((prev) => [
            {
              id: m.id,
              user: other,
              text: toastText,
              attachment: thread === 'secret' ? '' : attachmentPreview(m),
              at: m.createdAt,
              thread,
            },
            ...prev.filter((t) => t.user.id !== other.id),
          ].slice(0, MAX_MESSAGE_TOASTS))
        }
      }
    }
    // звук — и когда диалог открыт, но вкладка в фоне. Отметку о пропущенном звонке
    // озвучивать нечем: рингтон только что отзвонил, второй сигнал вдогонку — шум.
    if (m.senderId !== meId && m.kind !== 'missed_call' && (activeDmRef.current !== conversationKey || document.hidden)) {
      playNotification(true)
    }
  })

  sock.on('dm_message_updated', async (m: DMMessage) => {
    const otherId = m.senderId === meId ? m.recipientId : m.senderId
    if (!otherId) return
    const preview = m.deletedAt ? 'Сообщение удалено' : await decryptDmContent(otherId, m.content, m.thread === 'secret' ? 'secret' : 'main')
    setConversations((prev) =>
      prev.map((conversation) =>
        conversation.lastMessageId === m.id
          ? {
              ...conversation,
              lastContent: preview,
              lastAttachmentUrl: m.attachmentUrl,
              lastAttachmentName: m.attachmentName,
              lastAttachmentType: m.attachmentType,
            }
          : conversation
      )
    )
  })

  // удалена переписка с конкретным пользователем (мы или собеседник нажали
  // «Удалить из друзей»/«Заблокировать»/«Удалить переписку»). thread=null —
  // стёрты оба потока, иначе только названный. Чистим список и непрочитанное
  // без дожидания refetch.
  sock.on('dm_conversation_deleted', ({ userId, thread }: { userId: string; thread?: 'main' | 'secret' | null }) => {
    setConversations((prev) =>
      prev.filter((c) => c.user.id !== userId || (thread != null && c.thread !== thread))
    )
    if (thread !== 'secret') {
      setUnreadDms((prev) => {
        if (!(userId in prev)) return prev
        const next = { ...prev }
        delete next[userId]
        return next
      })
    }
    if (thread !== 'main') {
      setUnreadSecretDms((prev) => {
        if (!(userId in prev)) return prev
        const next = { ...prev }
        delete next[userId]
        return next
      })
    }
  })

  return () => {
    sock.off('dm_message')
    sock.off('dm_message_updated')
    sock.off('dm_conversation_deleted')
  }
}

// Групповые лички: новые/обновлённые сообщения и снимок группы.
export function registerGroupDmHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { meId, activeGroupDmRef, setGroupDms, setUnreadGroupDms, loadGroupDms } = deps

  sock.on('group_dm_message', (message: GroupDmMessage) => {
    const unread = message.senderId !== meId && activeGroupDmRef.current !== message.groupId
    setGroupDms((prev) => {
      const current = prev.find((group) => group.id === message.groupId)
      if (!current) {
        void loadGroupDms()
        return prev
      }
      const updated: GroupDm = {
        ...current,
        updatedAt: message.createdAt,
        lastMessage: message,
        unreadCount: unread ? current.unreadCount + 1 : current.unreadCount,
      }
      return [updated, ...prev.filter((group) => group.id !== message.groupId)]
    })
    if (unread) {
      setUnreadGroupDms((prev) => ({ ...prev, [message.groupId]: (prev[message.groupId] || 0) + 1 }))
    }
    if (message.senderId !== meId && (activeGroupDmRef.current !== message.groupId || document.hidden)) {
      playNotification()
    }
  })

  sock.on('group_dm_message_updated', (message: GroupDmMessage) => {
    setGroupDms((prev) => prev.map((group) =>
      group.id === message.groupId && group.lastMessage?.id === message.id
        ? { ...group, lastMessage: message }
        : group
    ))
  })

  sock.on('group_dm_update', (payload?: { groupId?: string; group?: Partial<GroupDm> }) => {
    if (payload?.groupId && payload.group) {
      setGroupDms((current) => {
        const existing = current.find((group) => group.id === payload.groupId)
        if (!existing) {
          const snapshot: Partial<GroupDm> = payload.group!
          if (
            typeof snapshot.id !== 'string' ||
            typeof snapshot.name !== 'string' ||
            typeof snapshot.ownerId !== 'string' ||
            typeof snapshot.createdAt !== 'string' ||
            typeof snapshot.updatedAt !== 'string' ||
            !Array.isArray(snapshot.members)
          ) {
            void loadGroupDms()
            return current
          }
          return [{
            ...snapshot,
            id: snapshot.id,
            name: snapshot.name,
            ownerId: snapshot.ownerId,
            createdAt: snapshot.createdAt,
            updatedAt: snapshot.updatedAt,
            members: snapshot.members,
            unreadCount: 0,
            lastMessage: null,
          }, ...current]
        }
        const updated = { ...existing, ...payload.group, id: existing.id }
        return [updated, ...current.filter((group) => group.id !== existing.id)]
      })
      return
    }
    // Старые события без снимка (переименование/удаление/выход) требуют сверки.
    void loadGroupDms()
  })

  return () => {
    sock.off('group_dm_message')
    sock.off('group_dm_message_updated')
    sock.off('group_dm_update')
  }
}

// Активность в обсуждениях сообществ: непрочитанное для индикатора.
export function registerDiscussionHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { meId, activeDiscussionRef, blockedIdsRef, setUnreadDiscussions } = deps

  // активность в обсуждениях сообществ (новый пост/тема) — копим непрочитанное для
  // индикатора на колокольчике. Приходит только по серверам, где я состою (комнаты server:),
  // поэтому членство дополнительно не проверяем. Своё авторство и открытое обсуждение пропускаем.
  sock.on(
    'discussion_activity',
    (a: { serverId: string; discussionId: string; title?: string; authorId: string }) => {
      if (!a?.discussionId || a.authorId === meId) return
      // Пост заблокированного сервер не покажет — значит и «новое» зажигать не о чем.
      if (blockedIdsRef.current.has(a.authorId)) return
      if (activeDiscussionRef.current === a.discussionId) return
      playNotification()
      setUnreadDiscussions((prev) => {
        const cur = prev[a.discussionId]
        return {
          ...prev,
          [a.discussionId]: {
            serverId: a.serverId,
            title: a.title || cur?.title || 'Обсуждение',
            count: (cur?.count || 0) + 1,
          },
        }
      })
    }
  )

  return () => {
    sock.off('discussion_activity')
  }
}

// Друзья и избранное: заявки, изменения дружбы, перечитывание избранного.
export function registerFriendHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { loadFriends, loadRequests, loadBlocks, loadConversations, refetchFavorites } = deps

  // живые заявки в друзья
  sock.on('friend_request', () => {
    playNotification()
    void loadFriends()
    void loadRequests()
  })

  // живое обновление дружбы на ОБЕИХ сторонах: принятие заявки, удаление из друзей,
  // блокировка. Сервер шлёт friend_update обоим участникам — обновляем списки.
  sock.on('friend_update', () => {
    void loadFriends()
    void loadRequests()
    void loadBlocks()
    void loadConversations()
  })

  // избранное изменилось на другой вкладке/устройстве этого же пользователя — перечитать.
  sock.on('favorites_update', refetchFavorites)

  return () => {
    sock.off('friend_request')
    sock.off('friend_update')
    sock.off('favorites_update', refetchFavorites)
  }
}

// Сообщества: обновления сервера, отзыв доступа и структурные изменения.
export function registerServerHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { setServers, setUnreadDiscussions, loadServers } = deps

  sock.on('server_updated', (data: Partial<Community> & { serverId: string }) => {
    setServers((prev) => prev.map((s) => (s.id === data.serverId ? { ...s, ...data } : s)))
  })

  const onServerAccessRevoked = ({ serverId }: { serverId: string }) => {
    setServers((prev) => prev.filter((server) => server.id !== serverId))
    setUnreadDiscussions((prev) => {
      const next = { ...prev }
      for (const [discussionId, unread] of Object.entries(next)) {
        if (unread.serverId === serverId) delete next[discussionId]
      }
      return next
    })
    void loadServers()
  }
  sock.on('server_access_revoked', onServerAccessRevoked)
  sock.on('server_kicked', onServerAccessRevoked)
  sock.on('server_structure_changed', loadServers)

  return () => {
    sock.off('server_updated')
    sock.off('server_access_revoked', onServerAccessRevoked)
    sock.off('server_kicked', onServerAccessRevoked)
    sock.off('server_structure_changed', loadServers)
  }
}

// Системные уведомления: объявления, входы в аккаунт, напоминания о событиях
// и сброс пароля администратором.
export function registerNoticeHandlers(sock: Socket, deps: AppSocketDeps): () => void {
  const { onLogoutRef, setAnnouncements, setSecurityAlerts, setEventReminders } = deps

  // новое системное объявление «что нового» — прилетает всем сразу при публикации.
  sock.on('announcement_new', (a: Announcement) => {
    playNotification()
    setAnnouncements((prev) => [a, ...prev].slice(0, 20))
  })

  // вход в аккаунт с какого-то устройства — прилетает на все остальные живьём.
  sock.on('security_alert', (alert: SecurityAlert) => {
    playNotification()
    setSecurityAlerts((prev) => [alert, ...prev].slice(0, 20))
  })

  // Администратор сбросил пароль: не ждём disconnect/reconnect и следующего HTTP-
  // запроса, а сразу очищаем локальную сессию. На следующем входе сервер вернёт флаг
  // обязательной смены пароля, поэтому основное приложение больше не смонтируется.
  sock.on('account_password_reset', () => onLogoutRef.current())

  // «событие начнётся через 15 минут» — приходит тем, кто идёт, и организатору.
  sock.on('event_reminder', (reminder: EventReminder) => {
    playNotification()
    setEventReminders((prev) => [reminder, ...prev.filter((r) => r.eventId !== reminder.eventId)].slice(0, 10))
  })

  return () => {
    sock.off('announcement_new')
    sock.off('security_alert')
    sock.off('account_password_reset')
    sock.off('event_reminder')
  }
}

import { useCallback, useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
import type { Socket } from 'socket.io-client'
import { api } from '../lib/net/api'
import type {
  Announcement,
  EventReminder,
  MessageToast,
  PersonUser,
  SecurityAlert,
} from './AppData'

// Зависимости прочих действий: сокет и токен сессии, сеттеры непрочитанного
// обсуждений/ников/онлайна/курсоров «видено» и ref активного обсуждения.
export interface AppDataMiscActionsDeps {
  socket: Socket | null
  token: string
  meId: string
  setUnreadDiscussions: Dispatch<SetStateAction<Record<string, { serverId: string; title: string; count: number }>>>
  activeDiscussionRef: { current: string | null }
  setNicknames: Dispatch<SetStateAction<Record<string, string>>>
  setOnlineUsers: Dispatch<SetStateAction<PersonUser[]>>
  announcements: Announcement[]
  seenAnnouncementsAt: number
  setSeenAnnouncementsAt: Dispatch<SetStateAction<number>>
  securityAlerts: SecurityAlert[]
  seenSecurityAlertsAt: number
  setSeenSecurityAlertsAt: Dispatch<SetStateAction<number>>
  setEventReminders: Dispatch<SetStateAction<EventReminder[]>>
  setMessageToasts: Dispatch<SetStateAction<MessageToast[]>>
}

// Прочие действия провайдера: прочтение обсуждений и активная тема, ник для
// друга (с дебаунсом сохранения), собственный статус, счётчики и курсоры
// «видено» объявлений и алертов безопасности, закрытие плашек и напоминаний.
// Вынесены из AppDataProvider — домен один только в смысле «остальное».
export function useAppDataMiscActions(deps: AppDataMiscActionsDeps) {
  const {
    socket,
    token,
    meId,
    setUnreadDiscussions,
    activeDiscussionRef,
    setNicknames,
    setOnlineUsers,
    announcements,
    seenAnnouncementsAt,
    setSeenAnnouncementsAt,
    securityAlerts,
    seenSecurityAlertsAt,
    setSeenSecurityAlertsAt,
    setEventReminders,
    setMessageToasts,
  } = deps

  // Таймеры сохранения ника принадлежат хуку: живут ровно пока жив провайдер.
  const nickSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  const markDiscussionRead = useCallback(
    (discussionId: string) => {
      // Отметку кладём на сервер: раньше непрочитанное в обсуждениях жило только в памяти
      // вкладки, и после перезагрузки индикатор обнулялся сам — «новое» терялось молча.
      api.markRead('discussion', discussionId, token).catch(() => {})
      setUnreadDiscussions((prev) => {
        if (!prev[discussionId]) return prev
        const n = { ...prev }
        delete n[discussionId]
        return n
      })
    },
    [token, setUnreadDiscussions]
  )
  const setActiveDiscussion = useCallback((discussionId: string | null) => {
    activeDiscussionRef.current = discussionId
  }, [activeDiscussionRef])
  const setFriendNickname = useCallback(
    (userId: string, value: string) => {
      const v = value.slice(0, 32)
      setNicknames((prev) => {
        const next = { ...prev }
        if (v.trim()) next[userId] = v
        else delete next[userId]
        return next
      })
      clearTimeout(nickSaveTimers.current[userId])
      nickSaveTimers.current[userId] = setTimeout(() => {
        api.setNickname(userId, v.trim(), token).catch(() => {})
      }, 500)
    },
    [token, setNicknames, nickSaveTimers]
  )
  const setStatus = useCallback(
    (text: string): Promise<void> =>
      new Promise((resolve, reject) => {
        if (!socket?.connected) {
          reject(new Error('Нет соединения с сервером'))
          return
        }
        const next = text.trim().slice(0, 80)
        socket.timeout(10_000).emit(
          'set_status',
          { text: next },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string }) => {
            if (timeoutError) {
              reject(new Error('Сервер не подтвердил изменение статуса'))
              return
            }
            if (!result?.ok) {
              reject(new Error(result?.error || 'Не удалось обновить статус'))
              return
            }
            setOnlineUsers((prev) =>
              prev.map((person) => (person.id === meId ? { ...person, statusText: next || null } : person))
            )
            resolve()
          }
        )
      }),
    [socket, meId, setOnlineUsers]
  )

  const unseenAnnouncementCount = useMemo(
    () => announcements.filter((a) => new Date(a.createdAt).getTime() > seenAnnouncementsAt).length,
    [announcements, seenAnnouncementsAt]
  )
  const unseenSecurityAlertCount = useMemo(
    () => securityAlerts.filter((a) => new Date(a.createdAt).getTime() > seenSecurityAlertsAt).length,
    [securityAlerts, seenSecurityAlertsAt]
  )
  const markSecurityAlertsSeen = useCallback(async () => {
    if (unseenSecurityAlertCount === 0) return
    try {
      const d = await api.markSecurityAlertsSeen(token)
      setSeenSecurityAlertsAt(d.seenAt ? new Date(d.seenAt).getTime() : Date.now())
    } catch {
      /* курсор не продвинулся — попробуем при следующем открытии колокольчика */
    }
  }, [token, unseenSecurityAlertCount, setSeenSecurityAlertsAt])

  const markAnnouncementsSeen = useCallback(async () => {
    if (unseenAnnouncementCount === 0) return
    try {
      const d = await api.markAnnouncementsSeen(token)
      setSeenAnnouncementsAt(d.seenAt ? new Date(d.seenAt).getTime() : Date.now())
    } catch {
      /* курсор не продвинулся — попробуем при следующем открытии колокольчика */
    }
  }, [unseenAnnouncementCount, token, setSeenAnnouncementsAt])

  const dismissEventReminder = useCallback((eventId: string) => {
    setEventReminders((prev) => prev.filter((r) => r.eventId !== eventId))
  }, [setEventReminders])

  const dismissMessageToast = useCallback((id: string) => {
    setMessageToasts((prev) => prev.filter((toast) => toast.id !== id))
  }, [setMessageToasts])

  return {
    markDiscussionRead,
    setActiveDiscussion,
    setFriendNickname,
    setStatus,
    unseenAnnouncementCount,
    unseenSecurityAlertCount,
    markSecurityAlertsSeen,
    markAnnouncementsSeen,
    dismissEventReminder,
    dismissMessageToast,
  }
}

import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { api } from '../lib/net/api'
import { decryptDmContent } from '../lib/crypto/e2ee'
import type {
  Announcement,
  Community,
  Conversation,
  FriendRequest,
  GroupDm,
  PersonUser,
  SecurityAlert,
} from './AppData'

export type AppDataLoader = (signal?: AbortSignal) => Promise<void>

// Состояние и служебные колбэки провайдера AppData, нужные загрузчикам.
// Провайдер владеет состоянием; здесь только HTTP-перечитывания списков.
export interface AppDataLoadersDeps {
  token: string
  setFriends: Dispatch<SetStateAction<PersonUser[]>>
  setBlockedIds: Dispatch<SetStateAction<Set<string>>>
  setIncoming: Dispatch<SetStateAction<FriendRequest[]>>
  setOutgoing: Dispatch<SetStateAction<FriendRequest[]>>
  setNicknames: Dispatch<SetStateAction<Record<string, string>>>
  setConversations: Dispatch<SetStateAction<Conversation[]>>
  setGroupDms: Dispatch<SetStateAction<GroupDm[]>>
  setUnreadGroupDms: Dispatch<SetStateAction<Record<string, number>>>
  setServers: Dispatch<SetStateAction<Community[]>>
  setAnnouncements: Dispatch<SetStateAction<Announcement[]>>
  setSeenAnnouncementsAt: Dispatch<SetStateAction<number>>
  setSecurityAlerts: Dispatch<SetStateAction<SecurityAlert[]>>
  setSeenSecurityAlertsAt: Dispatch<SetStateAction<number>>
  setFavorites: Dispatch<SetStateAction<Set<string>>>
  failLoad: (key: string) => void
  clearLoad: (key: string) => void
  markLoaded: (what: 'servers' | 'conversations') => void
}

// Загрузчики списков AppData: друзья, блокировки, заявки, ники, диалоги,
// группы, сообщества, объявления, алерты безопасности и избранное.
// Вынесены из AppDataProvider; состояние остаётся в провайдере и приходит
// сеттерами, отметки о сбое/успехе загрузки — failLoad/clearLoad/markLoaded.
export function useAppDataLoaders(deps: AppDataLoadersDeps) {
  const {
    token,
    setFriends,
    setBlockedIds,
    setIncoming,
    setOutgoing,
    setNicknames,
    setConversations,
    setGroupDms,
    setUnreadGroupDms,
    setServers,
    setAnnouncements,
    setSeenAnnouncementsAt,
    setSecurityAlerts,
    setSeenSecurityAlertsAt,
    setFavorites,
    failLoad,
    clearLoad,
    markLoaded,
  } = deps

  const loadFriends = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listFriends(token, signal)
      setFriends(d.friends)
      clearLoad('friends')
    } catch {
      // Отмена при реконнекте/размонтировании — не сбой сети.
      if (!signal?.aborted) failLoad('friends')
    }
  }, [token, setFriends, clearLoad, failLoad])
  const loadBlocks = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listBlocks(token, signal)
      setBlockedIds(new Set<string>(d.ids || []))
    } catch {
      /* игнор */
    }
  }, [token, setBlockedIds])
  const loadRequests = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listFriendRequests(token, signal)
      setIncoming(d.incoming)
      setOutgoing(d.outgoing)
      clearLoad('requests')
    } catch {
      if (!signal?.aborted) failLoad('requests')
    }
  }, [token, setIncoming, setOutgoing, clearLoad, failLoad])
  const loadNicknames = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getNicknames(token, signal)
      setNicknames(d.nicknames || {})
    } catch {
      /* игнор */
    }
  }, [token, setNicknames])
  const loadConversations = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listConversations(token, signal)
      // Превью последнего сообщения может быть E2E-шифроблобом — расшифровываем на клиенте.
      const convs: Conversation[] = await Promise.all(
        (d.conversations as Conversation[]).map(async (c) => ({
          ...c,
          // Старый сервер поля не присылает — такой диалог считаем обычным.
          thread: c.thread === 'secret' ? 'secret' : 'main',
          lastContent: await decryptDmContent(c.user.id, c.lastContent, c.thread === 'secret' ? 'secret' : 'main'),
        }))
      )
      setConversations(convs)
      clearLoad('conversations')
      // dataReady только после успеха: при сбое экран не должен решать, что человек новичок.
      markLoaded('conversations')
    } catch {
      if (!signal?.aborted) failLoad('conversations')
    }
  }, [token, setConversations, markLoaded, clearLoad, failLoad])
  const loadGroupDms = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await api.listGroupDms(token, signal)
      const groups = (data.groups || []) as GroupDm[]
      setGroupDms(groups)
      setUnreadGroupDms(
        Object.fromEntries(groups.filter((group) => group.unreadCount > 0).map((group) => [group.id, group.unreadCount]))
      )
      clearLoad('groupDms')
    } catch {
      if (!signal?.aborted) failLoad('groupDms')
    }
  }, [token, setGroupDms, setUnreadGroupDms, clearLoad, failLoad])
  const loadServers = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getServers(token, signal)
      if (Array.isArray(d.servers)) setServers(d.servers)
      clearLoad('servers')
      markLoaded('servers')
    } catch {
      if (!signal?.aborted) failLoad('servers')
    }
  }, [token, setServers, markLoaded, clearLoad, failLoad])
  const loadAnnouncements = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listAnnouncements(token, signal)
      setAnnouncements(d.announcements || [])
      setSeenAnnouncementsAt(d.seenAt ? new Date(d.seenAt).getTime() : 0)
    } catch {
      /* игнор */
    }
  }, [token, setAnnouncements, setSeenAnnouncementsAt])

  const loadSecurityAlerts = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listSecurityAlerts(token, signal)
      setSecurityAlerts(d.alerts || [])
      setSeenSecurityAlertsAt(d.seenAt ? new Date(d.seenAt).getTime() : 0)
    } catch {
      /* игнор */
    }
  }, [token, setSecurityAlerts, setSeenSecurityAlertsAt])

  // Просто перечитать избранное с сервера — вызывается и при старте, и по живому сигналу
  // favorites_update (другая вкладка/устройство что-то изменили).
  const refetchFavorites = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getFavorites(token, signal)
      setFavorites(new Set<string>(d.favorites || []))
    } catch {
      /* игнор */
    }
  }, [token, setFavorites])

  // Загрузка при старте + ОДНОРАЗОВАЯ миграция из localStorage (там избранное жило до
  // переезда на сервер). Гейт "на сервере пусто": если там уже есть хоть одна запись — не
  // первый запуск после обновления, миграцию не трогаем. Ключ localStorage не чистим —
  // просто больше не читаем и не пишем в него.
  const loadFavorites = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getFavorites(token, signal)
      const serverFavorites: string[] = d.favorites || []
      if (serverFavorites.length === 0) {
        let local: string[] = []
        try {
          local = JSON.parse(localStorage.getItem('favorites') || '[]')
        } catch {
          local = []
        }
        if (local.length > 0) {
          await Promise.all(local.map((id) => api.addFavorite(id, token).catch(() => {})))
          await refetchFavorites()
          return
        }
      }
      setFavorites(new Set<string>(serverFavorites))
    } catch {
      /* игнор */
    }
  }, [token, setFavorites, refetchFavorites])

  return {
    loadFriends,
    loadBlocks,
    loadRequests,
    loadNicknames,
    loadConversations,
    loadGroupDms,
    loadServers,
    loadAnnouncements,
    loadSecurityAlerts,
    refetchFavorites,
    loadFavorites,
  }
}

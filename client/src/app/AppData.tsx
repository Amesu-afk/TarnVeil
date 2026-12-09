import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { Socket } from 'socket.io-client'
import { api } from '../lib/net/api'
import { connectSocket, disconnectSocket } from '../lib/net/socket'
import { activate as e2eeActivate, configure as e2eeConfigure, encryptDmContent, decryptDmContent, decryptList } from '../lib/crypto/e2ee'
import { formatLastSeen } from '../lib/format'
import { setTabBadge } from '../lib/platform/tabBadge'
import { useAppCtx } from './AppContext'
import { useClock } from './Clock'
import {
  registerDmHandlers,
  registerDiscussionHandlers,
  registerFriendHandlers,
  registerGroupDmHandlers,
  registerNoticeHandlers,
  registerPresenceHandlers,
  registerServerHandlers,
  type AppSocketDeps,
} from './socketHandlers'

// Не «попробуйте ещё раз»: повтор ничего не изменит, пока ключа на устройстве нет.
// И не «войдите заново с паролем» — у гостя пароль случайный, он его не знает.
const NO_LOCAL_KEY_MESSAGE =
  'Ключ шифрования на этом устройстве недоступен. Сообщение не отправлено, чтобы оно не ушло открытым текстом.'

export interface PersonUser {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  lastSeenAt?: string | null
  role?: 'owner' | 'admin' | 'moderator' | 'member' // только в участниках сообщества
  statusText?: string | null // кастомный статус (приходит в presence, пока онлайн)
  rulesAccepted?: boolean // прошел ли онбординг
}

export interface FriendRequest {
  id: string
  user: PersonUser
}

// Плашка «пришло сообщение» поверх интерфейса. Живёт только в памяти вкладки:
// это подсказка о происходящем ПРЯМО СЕЙЧАС, а не список — историю держит переписка.
// thread обязателен: ответ и «прочитано» из плашки обязаны попасть в тот же поток,
// откуда пришло сообщение, — ответ на секретное сообщение открытым текстом в обычный
// чат был бы нарушением всего смысла секретного потока.
export interface MessageToast {
  id: string
  user: PersonUser
  text: string
  attachment: string
  at: string
  thread: 'main' | 'secret'
}

export interface Conversation {
  user: PersonUser
  // 'main' — обычный облачный чат, 'secret' — отдельный секретный (E2EE, без превью).
  thread: 'main' | 'secret'
  lastMessageId: string
  lastContent: string
  lastKind?: DMKind
  lastAt: string
  lastAttachmentUrl?: string | null
  lastAttachmentName?: string | null
  lastAttachmentType?: string | null
}

export interface DMReplyPreview {
  id: string
  content: string
  senderId: string
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  editedAt?: string | null
  deletedAt?: string | null
  sender: PersonUser
}

export interface DMReactionActor {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
  createdAt?: string | null
}

export interface DMReactionSummary {
  emoji: string
  count: number
  mine: boolean
  // Кто поставил — для аватарок в плашке реакции и окна «кто reacted» по правой кнопке.
  // Старые ответы сервера/форумные сводки могут не присылать список: тогда показываем число.
  reactors?: DMReactionActor[]
}

// Что за строка в переписке: обычное сообщение или системная отметка о пропущенном
// звонке. Старые серверы поля не присылают — отсутствие значения читаем как 'text'.
export type DMKind = 'text' | 'missed_call'

// Как показывать пользователя: заданное мной прозвище, иначе его имя. Тип вынесен
// отдельно, потому что нужен и самой функции, и ref'у для обработчиков сокета.
export type NameOf = (
  u?: { id?: string; userId?: string; username?: string; displayName?: string | null } | null
) => string

export interface DMMessage {
  id: string
  clientId?: string | null
  replyToId?: string | null
  replyTo?: DMReplyPreview | null
  content: string
  kind?: DMKind
  thread?: 'main' | 'secret'
  // Сообщение пришло сквозным шифроблобом. Для него нельзя запрашивать серверные
  // превью ссылок: сам URL уже часть приватного текста.
  encrypted?: boolean
  createdAt: string
  editedAt?: string | null
  deletedAt?: string | null
  senderId: string
  recipientId?: string
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  fileKey?: string | null // ключ E2EE-шифрования вложения (если оно зашифровано), см. lib/e2ee
  pinned?: boolean
  reactions?: DMReactionSummary[]
  delivery?: 'sending' | 'sent' | 'error' | 'read'
  sender: PersonUser
  recipient?: PersonUser
}

export interface Attachment {
  url: string
  name: string
  type: string
  size: number
}

export interface GroupDmMessage {
  id: string
  clientId?: string | null
  replyToId?: string | null
  replyTo?: DMReplyPreview | null
  groupId: string
  senderId: string
  content: string
  createdAt: string
  editedAt?: string | null
  deletedAt?: string | null
  pinned?: boolean
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  reactions?: DMReactionSummary[]
  delivery?: 'sending' | 'sent' | 'error'
  sender: PersonUser
}

export interface GroupDm {
  id: string
  name: string
  avatarUrl?: string | null
  ownerId: string
  createdAt: string
  updatedAt: string
  members: PersonUser[]
  unreadCount: number
  lastMessage?: GroupDmMessage | null
}

export interface Community {
  id: string
  name: string
  description?: string | null
  avatarUrl?: string | null
  bannerUrl?: string | null
  bannerFit?: 'contain' | 'cover' | 'stretch'
  ownerId: string
  onboardingEnabled?: boolean
  isDiscoverable?: boolean
  rules?: string | null
  channels: { id: string; name: string; type: string; categoryId?: string | null; isPrivate?: boolean }[]
  categories?: { id: string; name: string; position?: number }[]
  members: PersonUser[]
  // Сервер отдаёт только предпросмотр участников; полный состав — отдельным запросом.
  memberCount?: number
  myRole?: 'owner' | 'admin' | 'moderator' | 'member'
}

// Системное объявление «что нового» (публикует админ, обычно при деплое).
export interface Announcement {
  id: string
  title: string
  body: string
  createdAt: string
  createdBy: string
}

// Оповещение безопасности: в аккаунт вошли с устройства. Приходит сокетом на все
// остальные устройства и остаётся историей в колокольчике.
export interface SecurityAlert {
  id: string
  kind: string
  device: string
  ip: string | null
  createdAt: string
}

// Напоминание «событие вот-вот начнётся» — приходит сокетом за 15 минут до начала.
// Живёт только в памяти вкладки: после начала события оно неактуально (см. фильтр ниже).
export interface EventReminder {
  eventId: string
  serverId: string
  serverName: string
  channelId: string | null
  title: string
  startAt: string
}

export interface VoiceStateMember {
  socketId: string
  userId: string
  username: string
  displayName: string
}

// Результат действий с друзьями: UI показывает причину, а не молчит.
export interface FriendActionResult {
  ok: boolean
  message?: string
}

interface AppData {
  // presence + друзья
  online: Set<string>
  voiceChannelOf: (id: string) => string | null
  voiceState: Record<string, VoiceStateMember[]>
  friends: PersonUser[]
  servers: Community[]
  incoming: FriendRequest[]
  outgoing: FriendRequest[]
  favorites: Set<string>
  nameOf: (u: { id?: string; userId?: string; username: string; displayName?: string | null }) => string
  toggleFavorite: (id: string) => void
  addFriend: (name: string) => Promise<{ ok: boolean; message: string }>
  acceptRequest: (id: string) => Promise<FriendActionResult>
  declineRequest: (id: string) => Promise<FriendActionResult>
  removeFriend: (id: string) => Promise<FriendActionResult>
  deleteDmConversation: (id: string, thread?: 'main' | 'secret') => Promise<void>
  reload: () => void
  reloadServers: () => Promise<void>
  // Первичная загрузка сообществ и диалогов завершена: до этого пустые списки ничего
  // не значат. Нужен экрану первого входа, чтобы не принять «ещё не загрузилось» за «пусто».
  dataReady: boolean
  // Текст для баннера, если часть стартовых загрузок упала (пустой список ≠ пустота).
  loadError: string | null
  // личка
  socket: Socket | null
  // Живо ли реальное время. Нужен интерфейсу, чтобы не молчать при обрыве
  // посреди сессии: раньше индикатор был только на стартовой проверке токена.
  socketConnected: boolean
  conversations: Conversation[]
  unreadDms: Record<string, number>
  // Непрочитанное отдельного секретного потока: ключ — id собеседника, как и у
  // unreadDms. Держим отдельной картой, чтобы badge обычного и секретного чата
  // не смешивались и старые места (друзья, звонки) продолжали читать unreadDms.
  unreadSecretDms: Record<string, number>
  groupDms: GroupDm[]
  unreadGroupDms: Record<string, number>
  // Непрочитанные обсуждения сообществ: приходят с сервера при загрузке (ReadState, то есть
  // переживают перезагрузку) и растут живьём по сокету discussion_activity.
  unreadDiscussions: Record<string, { serverId: string; title: string; count: number }>
  // То же самое, свёрнутое по сообществам: сколько нового в каждом. Считаем здесь один раз —
  // иначе каждый список (карточки, мобильный экран, вкладка навигации) складывал бы сам.
  unreadByServer: Record<string, number>
  // Плашки «пришло сообщение» поверх интерфейса (см. shell/MessageToasts)
  messageToasts: MessageToast[]
  dismissMessageToast: (id: string) => void
  // Объявления «что нового» (последние 20) + сколько из них ещё не просмотрено.
  announcements: Announcement[]
  unseenAnnouncementCount: number
  markAnnouncementsSeen: () => Promise<void>
  // Оповещения безопасности (вход в аккаунт) — та же механика, что у объявлений.
  securityAlerts: SecurityAlert[]
  unseenSecurityAlertCount: number
  markSecurityAlertsSeen: () => Promise<void>
  // Напоминания о ближайших событиях (по сокету, только те, что ещё не начались)
  eventReminders: EventReminder[]
  dismissEventReminder: (eventId: string) => void
  sendDm: (
    peer: PersonUser,
    content: string,
    attachment?: Attachment,
    attachmentKey?: string,
    clientId?: string,
    replyToId?: string,
    thread?: 'main' | 'secret',
    forceEncrypted?: boolean
  ) => Promise<DMMessage>
  editDm: (peer: PersonUser, messageId: string, content: string, thread?: 'main' | 'secret') => Promise<DMMessage>
  deleteDm: (peer: PersonUser, messageId: string) => Promise<DMMessage>
  sendGroupDm: (
    groupId: string,
    content: string,
    attachment?: Attachment,
    clientId?: string,
    replyToId?: string
  ) => Promise<GroupDmMessage>
  editGroupDm: (messageId: string, content: string) => Promise<GroupDmMessage>
  deleteGroupDm: (messageId: string) => Promise<GroupDmMessage>
  markDmRead: (userId: string, thread?: 'main' | 'secret') => void
  markGroupDmRead: (groupId: string) => void
  markDiscussionRead: (discussionId: string) => void
  setActiveDm: (userId: string | null) => void
  setActiveGroupDm: (groupId: string | null) => void
  setActiveDiscussion: (discussionId: string | null) => void
  notifyDmTyping: (userId: string, thread?: 'main' | 'secret') => void
  notifyGroupDmTyping: (groupId: string) => void
  nicknames: Record<string, string>
  setFriendNickname: (userId: string, value: string) => void
  statusOf: (id: string) => string | null
  // Сырое «когда видели» без форматирования; подпись строит useLastSeenLabel.
  lastSeenAtOf: (id: string, fallback?: string | null) => string | null | undefined
  setStatus: (text: string) => Promise<void>
  reloadGroupDms: () => Promise<void>
}

const Ctx = createContext<AppData | null>(null)

export function useAppData(): AppData {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAppData использован вне <AppDataProvider>')
  return v
}

// Действия и редко меняющиеся данные — отдельно от ленты диалогов. DmPage больше
// не перерисовывается на каждое сообщение в любом чате: он читает только этот
// контекст и presence, а conversations ему не нужны.
export interface AppActions {
  socket: Socket | null
  favorites: Set<string>
  toggleFavorite: AppData['toggleFavorite']
  addFriend: AppData['addFriend']
  acceptRequest: AppData['acceptRequest']
  declineRequest: AppData['declineRequest']
  removeFriend: AppData['removeFriend']
  deleteDmConversation: AppData['deleteDmConversation']
  sendDm: AppData['sendDm']
  editDm: AppData['editDm']
  deleteDm: AppData['deleteDm']
  sendGroupDm: AppData['sendGroupDm']
  editGroupDm: AppData['editGroupDm']
  deleteGroupDm: AppData['deleteGroupDm']
  markDmRead: AppData['markDmRead']
  markGroupDmRead: AppData['markGroupDmRead']
  markDiscussionRead: AppData['markDiscussionRead']
  setActiveDm: AppData['setActiveDm']
  setActiveGroupDm: AppData['setActiveGroupDm']
  setActiveDiscussion: AppData['setActiveDiscussion']
  notifyDmTyping: AppData['notifyDmTyping']
  notifyGroupDmTyping: AppData['notifyGroupDmTyping']
  setFriendNickname: AppData['setFriendNickname']
  setStatus: AppData['setStatus']
  dismissMessageToast: AppData['dismissMessageToast']
}

export interface AppPresence {
  online: Set<string>
  friends: PersonUser[]
  nameOf: AppData['nameOf']
  nicknames: Record<string, string>
  statusOf: AppData['statusOf']
  lastSeenAtOf: AppData['lastSeenAtOf']
}

export interface AppKnownUsers {
  users: Record<string, PersonUser>
  // Участники существующих диалогов — меняется только при появлении/удалении
  // собеседника, а не при каждом новом сообщении.
  peers: PersonUser[]
}

// Групповые чаты меняются редко и не должны тянуть за собой всю ленту личных
// диалогов: GroupDmPage подписан только сюда.
export interface AppGroups {
  groupDms: GroupDm[]
  unreadGroupDms: Record<string, number>
  reloadGroupDms: () => Promise<void>
}

const ActionsCtx = createContext<AppActions | null>(null)
const PresenceCtx = createContext<AppPresence | null>(null)
const KnownUsersCtx = createContext<AppKnownUsers | null>(null)
const GroupsCtx = createContext<AppGroups | null>(null)

export function useGroups(): AppGroups {
  const v = useContext(GroupsCtx)
  if (!v) throw new Error('useGroups использован вне <AppDataProvider>')
  return v
}

export function useAppActions(): AppActions {
  const v = useContext(ActionsCtx)
  if (!v) throw new Error('useAppActions использован вне <AppDataProvider>')
  return v
}

export function usePresence(): AppPresence {
  const v = useContext(PresenceCtx)
  if (!v) throw new Error('usePresence использован вне <AppDataProvider>')
  return v
}

export function useKnownUsers(): AppKnownUsers {
  const v = useContext(KnownUsersCtx)
  if (!v) throw new Error('useKnownUsers использован вне <AppDataProvider>')
  return v
}

// Общий слой данных нового интерфейса: сокет (presence + личка), друзья, заявки, ники.
export function AppDataProvider({ children }: { children: ReactNode }) {
  const { token, user, onLogout } = useAppCtx()
  const meId = user.id
  // Привязываем модуль E2EE к текущей сессии до того, как дочерние страницы начнут
  // расшифровывать (на перезагрузке приватный ключ поднимется с устройства из IndexedDB).
  e2eeConfigure(token, meId)

  useEffect(() => {
    e2eeActivate(token, meId)
  }, [token, meId])

  const [onlineUsers, setOnlineUsers] = useState<PersonUser[]>([])
  const [lastSeenById, setLastSeenById] = useState<Record<string, string>>({})
  const [voiceState, setVoiceState] = useState<Record<string, VoiceStateMember[]>>({})
  const [friends, setFriends] = useState<PersonUser[]>([])
  const [servers, setServers] = useState<Community[]>([])
  const [incoming, setIncoming] = useState<FriendRequest[]>([])
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([])
  const [nicknames, setNicknames] = useState<Record<string, string>>({})
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [unreadDms, setUnreadDms] = useState<Record<string, number>>({})
  const [unreadSecretDms, setUnreadSecretDms] = useState<Record<string, number>>({})
  const [groupDms, setGroupDms] = useState<GroupDm[]>([])
  const [unreadGroupDms, setUnreadGroupDms] = useState<Record<string, number>>({})
  const [unreadDiscussions, setUnreadDiscussions] = useState<
    Record<string, { serverId: string; title: string; count: number }>
  >({})
  const [messageToasts, setMessageToasts] = useState<MessageToast[]>([])
  const [socket, setSocket] = useState<Socket | null>(null)
  const [socketConnected, setSocketConnected] = useState(false)
  const [favorites, setFavorites] = useState<Set<string>>(new Set())
  // Те, с кем есть блокировка в любую сторону. Их содержимое сервер и так не отдаёт;
  // клиенту список нужен для событий, которые содержимого не несут, — прежде всего
  // discussion_activity, зажигающий непрочитанное в обсуждении, куда идти незачем.
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set())
  const [announcements, setAnnouncements] = useState<Announcement[]>([])
  // «До какого момента я это уже видел» — курсор с сервера (User.announcementsSeenAt),
  // синхронизирован между устройствами. 0 = ни разу не открывал (см. loadAnnouncements).
  const [seenAnnouncementsAt, setSeenAnnouncementsAt] = useState<number>(0)
  const [eventReminders, setEventReminders] = useState<EventReminder[]>([])
  const [securityAlerts, setSecurityAlerts] = useState<SecurityAlert[]>([])
  const [seenSecurityAlertsAt, setSeenSecurityAlertsAt] = useState<number>(0)
  // Пустые списки на старте и пустые списки у нового пользователя выглядят одинаково.
  // Флаг поднимается, когда сообщества и диалоги ЗАГРУЖЕНЫ хотя бы раз, — до этого
  // экран первого входа не имеет права решать, что человек новичок (см. useWelcome).
  const [dataReady, setDataReady] = useState(false)
  // Пустой список и сбой сети раньше выглядели одинаково. Храним ключи упавших
  // загрузок: баннер в оболочке предложит повторить, а данные не подменяются пустотой.
  const [failedLoads, setFailedLoads] = useState<Set<string>>(new Set())
  const failLoad = useCallback((key: string) => {
    setFailedLoads((prev) => (prev.has(key) ? prev : new Set(prev).add(key)))
  }, [])
  const clearLoad = useCallback((key: string) => {
    setFailedLoads((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])
  const loadError = failedLoads.size > 0 ? 'Не удалось загрузить часть данных. Проверьте связь.' : null
  const firstLoad = useRef({ servers: false, conversations: false })
  const markLoaded = useCallback((what: 'servers' | 'conversations') => {
    firstLoad.current[what] = true
    if (firstLoad.current.servers && firstLoad.current.conversations) setDataReady(true)
  }, [])

  const activeDmRef = useRef<string | null>(null)
  const activeGroupDmRef = useRef<string | null>(null)
  const activeDiscussionRef = useRef<string | null>(null)
  const typingSentRef = useRef(0)
  const groupTypingSentRef = useRef(0)
  const nickSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const onLogoutRef = useRef(onLogout)
  useEffect(() => {
    onLogoutRef.current = onLogout
  }, [onLogout])

  // Имя собеседника нужно обработчикам сокета, а те подписываются ОДИН раз: их эффект
  // не зависит от nicknames, иначе каждое переименование рвало бы подписку. Поэтому
  // сам nameOf (он ниже, потому что читает nicknames) отдаём через ref — без него
  // плашка на десктопе показывала бы имя, известное на момент подписки, и уже
  // переименованный контакт приходил бы под старым.
  const nameOfRef = useRef<NameOf>(() => 'Пользователь')

  // Обработчики сокета подписываются ОДИН раз — читают список блокировок через ref
  // по той же причине, что и nameOf выше.
  const blockedIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    blockedIdsRef.current = blockedIds
  }, [blockedIds])

  const loadFriends = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listFriends(token, signal)
      setFriends(d.friends)
      clearLoad('friends')
    } catch {
      // Отмена при реконнекте/размонтировании — не сбой сети.
      if (!signal?.aborted) failLoad('friends')
    }
  }, [token, clearLoad, failLoad])
  const loadBlocks = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listBlocks(token, signal)
      setBlockedIds(new Set<string>(d.ids || []))
    } catch {
      /* игнор */
    }
  }, [token])
  const loadRequests = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listFriendRequests(token, signal)
      setIncoming(d.incoming)
      setOutgoing(d.outgoing)
      clearLoad('requests')
    } catch {
      if (!signal?.aborted) failLoad('requests')
    }
  }, [token, clearLoad, failLoad])
  const loadNicknames = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getNicknames(token, signal)
      setNicknames(d.nicknames || {})
    } catch {
      /* игнор */
    }
  }, [token])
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
  }, [token, markLoaded, clearLoad, failLoad])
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
  }, [token, clearLoad, failLoad])
  const loadServers = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getServers(token, signal)
      if (Array.isArray(d.servers)) setServers(d.servers)
      clearLoad('servers')
      markLoaded('servers')
    } catch {
      if (!signal?.aborted) failLoad('servers')
    }
  }, [token, markLoaded, clearLoad, failLoad])
  const loadAnnouncements = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listAnnouncements(token, signal)
      setAnnouncements(d.announcements || [])
      setSeenAnnouncementsAt(d.seenAt ? new Date(d.seenAt).getTime() : 0)
    } catch {
      /* игнор */
    }
  }, [token])

  const loadSecurityAlerts = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.listSecurityAlerts(token, signal)
      setSecurityAlerts(d.alerts || [])
      setSeenSecurityAlertsAt(d.seenAt ? new Date(d.seenAt).getTime() : 0)
    } catch {
      /* игнор */
    }
  }, [token])

  // Просто перечитать избранное с сервера — вызывается и при старте, и по живому сигналу
  // favorites_update (другая вкладка/устройство что-то изменили).
  const refetchFavorites = useCallback(async (signal?: AbortSignal) => {
    try {
      const d = await api.getFavorites(token, signal)
      setFavorites(new Set<string>(d.favorites || []))
    } catch {
      /* игнор */
    }
  }, [token])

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
  }, [token, refetchFavorites])

  // Сокет (presence + личка) + первичная загрузка. Живёт, пока смонтирована оболочка.
  useEffect(() => {
    const sock = connectSocket(token)
    setSocket(sock)
    setSocketConnected(sock.connected)
    // Один набор загрузок на текущее поколение соединения. Повторный connect
    // (реконнект, StrictMode в dev) отменяет предыдущий набор: иначе два ответа
    // приходят в произвольном порядке и старые данные перезаписывают новые.
    let loadController = new AbortController()
    const reload = () => {
      loadController.abort()
      loadController = new AbortController()
      const signal = loadController.signal
      void loadConversations(signal)
      void loadGroupDms(signal)
      void loadFriends(signal)
      void loadRequests(signal)
      void loadServers(signal)
      void loadAnnouncements(signal)
      void loadSecurityAlerts(signal)
      void loadFavorites(signal)
      api
        .getUnread(token, signal)
        .then((d) => {
          setUnreadDms(d.dms || {})
          setUnreadSecretDms(d.secretDms || {})
          setUnreadDiscussions(d.discussions || {})
        })
        .catch(() => {})
    }

    // Обработчики по доменам живут в socketHandlers.ts; здесь только сокет,
    // первичная загрузка (reload) и соединение. Зависимости собираем одним
    // объектом: ref'ы нужны, чтобы подписки не пересобирались от смены ников
    // и блокировок (см. nameOfRef/blockedIdsRef выше).
    const socketDeps: AppSocketDeps = {
      meId,
      token,
      activeDmRef,
      activeGroupDmRef,
      activeDiscussionRef,
      blockedIdsRef,
      nameOfRef,
      onLogoutRef,
      setOnlineUsers,
      setLastSeenById,
      setVoiceState,
      setFriends,
      setConversations,
      setUnreadDms,
      setUnreadSecretDms,
      setMessageToasts,
      setGroupDms,
      setUnreadGroupDms,
      loadGroupDms,
      setUnreadDiscussions,
      setServers,
      loadServers,
      setAnnouncements,
      setSecurityAlerts,
      setEventReminders,
      loadFriends,
      loadRequests,
      loadBlocks,
      loadConversations,
      refetchFavorites,
    }
    const unregisterSocket = [
      registerPresenceHandlers(sock, socketDeps),
      registerDmHandlers(sock, socketDeps),
      registerGroupDmHandlers(sock, socketDeps),
      registerDiscussionHandlers(sock, socketDeps),
      registerFriendHandlers(sock, socketDeps),
      registerServerHandlers(sock, socketDeps),
      registerNoticeHandlers(sock, socketDeps),
    ]

    // Сообщаем серверу, активно ли приложение (видимо ли). На мобилке свёрнутый WebView ещё
    // висит подключённым, поэтому пуш сервер шлёт по «нет активного устройства», а не «офлайн».
    const emitAppState = () => {
      sock.emit('app_state', { foreground: !document.hidden })
    }
    // Socket.IO не буферизует события, пока соединение ещё не установлено или разорвано.
    // Поэтому синхронизируем серверное состояние после КАЖДОГО connect, включая самый первый:
    // иначе заявка, пришедшая между начальной HTTP-загрузкой и первым handshake, видна только после F5.
    const onConnect = () => {
      setSocketConnected(true)
      emitAppState()
      reload()
    }
    sock.on('connect', onConnect)
    const onSocketDisconnect = () => setSocketConnected(false)
    const onSocketConnectError = () => setSocketConnected(false)
    sock.on('disconnect', onSocketDisconnect)
    sock.on('connect_error', onSocketConnectError)
    emitAppState()
    document.addEventListener('visibilitychange', emitAppState)

    reload()
    void loadBlocks(loadController.signal)
    void loadNicknames(loadController.signal)

    return () => {
      loadController.abort()
      document.removeEventListener('visibilitychange', emitAppState)
      sock.off('connect', onConnect)
      sock.off('disconnect', onSocketDisconnect)
      sock.off('connect_error', onSocketConnectError)
      unregisterSocket.forEach((unregister) => unregister())
      setSocket(null)
      disconnectSocket()
    }
  }, [
    token,
    meId,
    loadFriends,
    loadRequests,
    loadBlocks,
    loadNicknames,
    loadConversations,
    loadGroupDms,
    loadServers,
    loadAnnouncements,
    loadSecurityAlerts,
    loadFavorites,
    refetchFavorites
  ])

  const online = useMemo(() => new Set(onlineUsers.map((u) => u.id)), [onlineUsers])
  const statuses = useMemo(() => {
    const m = new Map<string, string>()
    friends.forEach((u) => {
      if (u.statusText) m.set(u.id, u.statusText)
    })
    conversations.forEach((c) => {
      if (c.user.statusText) m.set(c.user.id, c.user.statusText)
    })
    onlineUsers.forEach((u) => {
      if (u.statusText) m.set(u.id, u.statusText)
      else m.delete(u.id)
    })
    return m
  }, [friends, conversations, onlineUsers])
  const statusOf = useCallback((id: string): string | null => statuses.get(id) || null, [statuses])
  // Когда человека видели в последний раз: свежее из двух — то, что принёс presence
  // по сокету, и то, что пришло вместе с самим пользователем. Здесь только ФАКТ,
  // без форматирования: подпись «был 3 минуты назад» зависит от текущего времени, а
  // ему тикать внутри этого провайдера нельзя — тик перерисовывал бы всё приложение
  // (см. Clock.tsx). Готовую подпись отдаёт useLastSeenLabel ниже.
  const lastSeenAtOf = useCallback(
    (id: string, fallback?: string | null): string | null | undefined => {
      const realtime = lastSeenById[id]
      const parsedRealtime = realtime ? new Date(realtime).getTime() : 0
      const parsedFallback = fallback ? new Date(fallback).getTime() : 0
      const realtimeAt = Number.isFinite(parsedRealtime) ? parsedRealtime : 0
      const fallbackAt = Number.isFinite(parsedFallback) ? parsedFallback : 0
      return realtimeAt >= fallbackAt ? realtime : fallback
    },
    [lastSeenById]
  )

  // Голос-presence: в каком голосовом канале/звонке сейчас пользователь (из voice_state сокета)
  const voiceByUser = useMemo(() => {
    const m = new Map<string, string>()
    for (const [channelId, members] of Object.entries(voiceState)) {
      ;(members || []).forEach((p) => m.set(p.userId, channelId))
    }
    return m
  }, [voiceState])
  const voiceChannelOf = useCallback((id: string): string | null => voiceByUser.get(id) || null, [voiceByUser])

  const nameOf = useCallback<NameOf>(
    (u) => {
      if (!u) return 'Пользователь'
      const id = u.id ?? u.userId
      return (id ? nicknames[id] : undefined) || u.displayName || u.username || 'Пользователь'
    },
    [nicknames]
  )

  // Держим ref в ногу с актуальным nameOf — им пользуются обработчики сокета,
  // подписанные один раз (см. nameOfRef выше).
  useEffect(() => {
    nameOfRef.current = nameOf
  }, [nameOf])

  // Оптимистично переключаем сразу; запрос к серверу — в фоне. Ответный favorites_update
  // прилетит и на этот же таб (лишний, но безобидный refetchFavorites — Set уже совпадает).
  const toggleFavorite = useCallback(
    (id: string) => {
      setFavorites((prev) => {
        const isFav = prev.has(id)
        const next = new Set(prev)
        if (isFav) next.delete(id)
        else next.add(id)
        ;(isFav ? api.removeFavorite(id, token) : api.addFavorite(id, token)).catch(() => {})
        return next
      })
    },
    [token]
  )

  const addFriend = useCallback(
    async (name: string): Promise<{ ok: boolean; message: string }> => {
      const n = name.trim()
      if (!n) return { ok: false, message: '' }
      try {
        const res = await api.sendFriendRequest(n, token)
        await Promise.all([loadFriends(), loadRequests()])
        return {
          ok: true,
          message: res.status === 'accepted' ? `Теперь вы друзья с ${n} ✓` : `Заявка отправлена: ${n} ✓`,
        }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось' }
      }
    },
    [token, loadFriends, loadRequests]
  )
  const acceptRequest = useCallback(
    async (id: string): Promise<FriendActionResult> => {
      try {
        await api.acceptFriendRequest(id, token)
        await Promise.all([loadFriends(), loadRequests()])
        return { ok: true }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось принять заявку' }
      }
    },
    [token, loadFriends, loadRequests]
  )
  const declineRequest = useCallback(
    async (id: string): Promise<FriendActionResult> => {
      try {
        await api.declineFriendRequest(id, token)
        await loadRequests()
        return { ok: true }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось отклонить заявку' }
      }
    },
    [token, loadRequests]
  )
  const removeFriend = useCallback(
    async (id: string): Promise<FriendActionResult> => {
      try {
        await api.removeFriend(id, token)
        await loadFriends()
        return { ok: true }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось удалить друга' }
      }
    },
    [token, loadFriends]
  )
  const deleteDmConversation = useCallback(
    async (id: string, thread?: 'main' | 'secret') => {
      // Сервер сам шлёт `dm_conversation_deleted` обоим — он же чистит локальный state.
      // Здесь только дергаем эндпоинт; ошибку пробрасываем наружу, чтобы UI показал alert.
      await api.deleteDmConversation(id, token, thread)
    },
    [token]
  )
  const reload = useCallback(() => {
    void loadFriends()
    void loadRequests()
    void loadNicknames()
    void loadConversations()
    void loadGroupDms()
    void loadServers()
  }, [loadFriends, loadRequests, loadNicknames, loadConversations, loadGroupDms, loadServers])

  // --- личка ---
  const sendDm = useCallback(
    async (
      peer: PersonUser,
      content: string,
      attachment?: Attachment,
      attachmentKey?: string,
      clientId?: string,
      replyToId?: string,
      thread: 'main' | 'secret' = 'main',
      forceEncrypted = false
    ): Promise<DMMessage> => {
      const text = content.trim()
      if (!text && !attachment) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      // Обычный чат — облачный: текст уходит как есть, сервер шифрует его at-rest,
      // поэтому превью ссылок работают. Секретный поток — всегда E2EE и fail-closed:
      // без общего ключа сообщение не отправляется вовсе, а не ложится открытым.
      // attachmentKey — ключ уже зашифрованного файла старого E2EE-сообщения: его
      // конверт обязан остаться зашифрованным в любом потоке.
      let payload = text
      if (thread === 'secret' || attachmentKey || forceEncrypted) {
        const envelope = attachmentKey ? JSON.stringify({ t: text, fk: attachmentKey }) : text
        const outcome = await encryptDmContent(peer.id, envelope, thread)
        if (!outcome.ok || !outcome.encrypted) {
          throw new Error(
            thread === 'secret'
              ? 'Секретный чат недоступен: у собеседника нет ключа сквозного шифрования'
              : outcome.ok && outcome.reason === 'peer-key-unavailable'
                ? 'Ключ собеседника сейчас недоступен. Сообщение не отправлено, чтобы оно не ушло открытым текстом.'
                : NO_LOCAL_KEY_MESSAGE
          )
        }
        payload = outcome.content
      }
      const localId = clientId || `dm:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`
      const delivered = await new Promise<DMMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'dm_send',
          {
            clientId: localId,
            recipientId: peer.id,
            thread,
            content: payload,
            attachment: attachment ?? undefined,
            replyToId: replyToId || undefined,
          },
          async (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: DMMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил отправку'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось отправить сообщение'))
            const [openMessage] = await decryptList(peer.id, [result.message], thread)
            resolve({ ...openMessage, delivery: 'sent' })
          }
        )
      })
      setConversations((prev) => [
        {
          user: peer,
          thread,
          lastMessageId: delivered.id,
          lastContent: text,
          lastAt: delivered.createdAt,
          lastAttachmentUrl: delivered.attachmentUrl,
          lastAttachmentName: delivered.attachmentName,
          lastAttachmentType: delivered.attachmentType,
        },
        ...prev.filter((c) => !(c.user.id === peer.id && c.thread === thread)),
      ])
      return delivered
    },
    [socket]
  )
  const editDm = useCallback(
    async (peer: PersonUser, messageId: string, content: string, thread: 'main' | 'secret' = 'main'): Promise<DMMessage> => {
      const text = content.trim()
      if (!text) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      // В секретном потоке правка тоже обязана остаться E2EE: сервер отклонит
      // открытый текст, поэтому не пытаемся «сначала отправить, потом разберёмся».
      let payload = text
      if (thread === 'secret') {
        const outcome = await encryptDmContent(peer.id, text, 'secret')
        if (!outcome.ok || !outcome.encrypted) {
          throw new Error('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования')
        }
        payload = outcome.content
      }
      return new Promise<DMMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'dm_edit',
          { messageId, content: payload },
          async (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: DMMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил изменение'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось изменить сообщение'))
            const [openMessage] = await decryptList(peer.id, [result.message], thread)
            resolve({ ...openMessage, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const deleteDm = useCallback(
    async (peer: PersonUser, messageId: string): Promise<DMMessage> => {
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      return new Promise<DMMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'dm_delete',
          { messageId },
          async (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: DMMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил удаление'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось удалить сообщение'))
            const [openMessage] = await decryptList(
              peer.id,
              [result.message],
              result.message.thread === 'secret' ? 'secret' : 'main'
            )
            resolve({ ...openMessage, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const sendGroupDm = useCallback(
    async (
      groupId: string,
      content: string,
      attachment?: Attachment,
      clientId?: string,
      replyToId?: string
    ): Promise<GroupDmMessage> => {
      const text = content.trim()
      if (!text && !attachment) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      const localId = clientId || `groupdm:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`
      return new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'group_dm_send',
          { groupId, content: text, attachment: attachment ?? undefined, clientId: localId, replyToId },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил отправку'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось отправить сообщение'))
            resolve({ ...result.message, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const editGroupDm = useCallback(
    async (messageId: string, content: string): Promise<GroupDmMessage> => {
      const text = content.trim()
      if (!text) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      return new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'group_dm_edit',
          { messageId, content: text },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил изменение'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось изменить сообщение'))
            resolve({ ...result.message, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const deleteGroupDm = useCallback(
    async (messageId: string): Promise<GroupDmMessage> => {
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      return new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'group_dm_delete',
          { messageId },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил удаление'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось удалить сообщение'))
            resolve({ ...result.message, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const markDmRead = useCallback(
    (userId: string, thread: 'main' | 'secret' = 'main') => {
      api.markRead(thread === 'secret' ? 'dm_secret' : 'dm', userId, token).catch(() => {})
      const clear = (setter: typeof setUnreadDms) =>
        setter((prev) => {
          if (!prev[userId]) return prev
          const n = { ...prev }
          delete n[userId]
          return n
        })
      if (thread === 'secret') clear(setUnreadSecretDms)
      else clear(setUnreadDms)
    },
    [token]
  )
  const setActiveDm = useCallback((userId: string | null) => {
    activeDmRef.current = userId
  }, [])
  const markGroupDmRead = useCallback(
    (groupId: string) => {
      api.markGroupDmRead(groupId, token).catch(() => {})
      setUnreadGroupDms((prev) => {
        if (!prev[groupId]) return prev
        const next = { ...prev }
        delete next[groupId]
        return next
      })
      setGroupDms((prev) => prev.map((group) => (group.id === groupId ? { ...group, unreadCount: 0 } : group)))
    },
    [token]
  )
  const setActiveGroupDm = useCallback((groupId: string | null) => {
    activeGroupDmRef.current = groupId
  }, [])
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
    [token]
  )
  const setActiveDiscussion = useCallback((discussionId: string | null) => {
    activeDiscussionRef.current = discussionId
  }, [])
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
    [token]
  )
  const notifyDmTyping = useCallback(
    (userId: string, thread: 'main' | 'secret' = 'main') => {
      const now = Date.now()
      if (now - typingSentRef.current < 2500) return
      typingSentRef.current = now
      socket?.emit('dm_typing', { toUserId: userId, thread })
    },
    [socket]
  )
  // Отдельный счётчик от лички: иначе печать в одном чате глушила бы событие в другом,
  // если переключиться между ними быстрее окна троттлинга.
  const notifyGroupDmTyping = useCallback(
    (groupId: string) => {
      const now = Date.now()
      if (now - groupTypingSentRef.current < 2500) return
      groupTypingSentRef.current = now
      socket?.emit('group_dm_typing', { groupId })
    },
    [socket]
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
    [socket, meId]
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
  }, [token, unseenSecurityAlertCount])

  const markAnnouncementsSeen = useCallback(async () => {
    if (unseenAnnouncementCount === 0) return
    try {
      const d = await api.markAnnouncementsSeen(token)
      setSeenAnnouncementsAt(d.seenAt ? new Date(d.seenAt).getTime() : Date.now())
    } catch {
      /* курсор не продвинулся — попробуем при следующем открытии колокольчика */
    }
  }, [unseenAnnouncementCount, token])

  const dismissEventReminder = useCallback((eventId: string) => {
    setEventReminders((prev) => prev.filter((r) => r.eventId !== eventId))
  }, [])

  const dismissMessageToast = useCallback((id: string) => {
    setMessageToasts((prev) => prev.filter((toast) => toast.id !== id))
  }, [])

  // «Прочитано» нажали в системном уведомлении: сам запрос уже сделал service worker,
  // здесь только гасим счётчик. Сервер о прочтении не оповещает — счётчик живёт в памяти
  // вкладки, и без этого сообщения значок продолжал бы гореть при отмеченной переписке.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; userId?: string; thread?: 'main' | 'secret' } | null
      if (data?.type !== 'dm-read' || !data.userId) return
      const userId = data.userId
      const clear = data.thread === 'secret' ? setUnreadSecretDms : setUnreadDms
      clear((prev) => {
        if (!prev[userId]) return prev
        const next = { ...prev }
        delete next[userId]
        return next
      })
      // Плашка этого же собеседника после «прочитано» — уже неактуальна.
      setMessageToasts((prev) => prev.filter((toast) => toast.user.id !== userId))
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [])

  // Непрочитанное в заголовке вкладки и на её значке. Единственный способ узнать о
  // сообщении, когда вкладка не на виду: уведомления браузера мы намеренно не
  // показываем (см. lib/webPush), а вкладку человек видит в списке всегда.
  const unreadMessages =
    Object.values(unreadDms).reduce((sum, n) => sum + n, 0) +
    Object.values(unreadSecretDms).reduce((sum, n) => sum + n, 0) +
    Object.values(unreadGroupDms).reduce((sum, n) => sum + n, 0)
  useEffect(() => {
    setTabBadge(unreadMessages)
  }, [unreadMessages])
  useEffect(() => () => setTabBadge(0), [])

  // Сколько нового в каждом сообществе — сумма по его обсуждениям.
  const unreadByServer = useMemo(() => {
    const out: Record<string, number> = {}
    for (const unread of Object.values(unreadDiscussions)) {
      out[unread.serverId] = (out[unread.serverId] || 0) + unread.count
    }
    return out
  }, [unreadDiscussions])

  // Один объект на всех потребителей, но только пока меняется что-то из полей.
  // Без мемоизации любой ре-рендер провайдера (например, presence-пакет без реальных
  // изменений) отдавал новый объект и перерисовывал все 40+ компонентов.
  const value: AppData = useMemo(() => ({
    online,
    voiceChannelOf,
    friends,
    servers,
    incoming,
    outgoing,
    favorites,
    nameOf,
    toggleFavorite,
    addFriend,
    acceptRequest,
    declineRequest,
    removeFriend,
    deleteDmConversation,
    reload,
    dataReady,
    loadError,
    socket,
    socketConnected,
    conversations,
    unreadDms,
    unreadSecretDms,
    groupDms,
    unreadGroupDms,
    unreadDiscussions,
    unreadByServer,
    messageToasts,
    dismissMessageToast,
    announcements,
    securityAlerts,
    unseenSecurityAlertCount,
    markSecurityAlertsSeen,
    unseenAnnouncementCount,
    eventReminders,
    dismissEventReminder,
    markAnnouncementsSeen,
    sendDm,
    editDm,
    deleteDm,
    sendGroupDm,
    editGroupDm,
    deleteGroupDm,
    markDmRead,
    markGroupDmRead,
    markDiscussionRead,
    setActiveDm,
    setActiveGroupDm,
    setActiveDiscussion,
    notifyDmTyping,
    notifyGroupDmTyping,
    nicknames,
    setFriendNickname,
    statusOf,
    lastSeenAtOf,
    setStatus,
    voiceState,
    reloadGroupDms: loadGroupDms,
    reloadServers: loadServers,
  }), [
    online, voiceChannelOf, friends, servers, incoming, outgoing, favorites, nameOf,
    toggleFavorite, addFriend, acceptRequest, declineRequest, removeFriend,
    deleteDmConversation, reload, dataReady, loadError, socket, socketConnected, conversations, unreadDms,
    unreadSecretDms, groupDms, unreadGroupDms, unreadDiscussions, unreadByServer,
    messageToasts, dismissMessageToast, announcements, securityAlerts,
    unseenSecurityAlertCount, markSecurityAlertsSeen, unseenAnnouncementCount,
    eventReminders, dismissEventReminder, markAnnouncementsSeen, sendDm, editDm,
    deleteDm, sendGroupDm, editGroupDm, deleteGroupDm, markDmRead, markGroupDmRead,
    markDiscussionRead, setActiveDm, setActiveGroupDm, setActiveDiscussion,
    notifyDmTyping, notifyGroupDmTyping, nicknames, setFriendNickname, statusOf,
    lastSeenAtOf, setStatus, voiceState, loadGroupDms, loadServers,
  ])

  // Стабильный справочник пользователей: обновляется при появлении нового человека
  // или смене ника/аватарки, но не при каждом сообщении. По нему DmPage находит
  // собеседника, не подписываясь на всю ленту диалогов.
  const [knownUserMap, setKnownUserMap] = useState<Record<string, PersonUser>>({})
  const [knownPeers, setKnownPeers] = useState<PersonUser[]>([])
  const rememberUsers = useCallback((people: PersonUser[]) => {
    setKnownUserMap((prev) => {
      let changed = false
      const next = { ...prev }
      for (const person of people) {
        if (!person?.id) continue
        const old = next[person.id]
        if (!old || old.username !== person.username || old.displayName !== person.displayName || old.avatarUrl !== person.avatarUrl) {
          next[person.id] = person
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])
  useEffect(() => { rememberUsers([user]) }, [user, rememberUsers])
  useEffect(() => { rememberUsers(friends) }, [friends, rememberUsers])
  useEffect(() => { rememberUsers(conversations.map((conversation) => conversation.user)) }, [conversations, rememberUsers])
  useEffect(() => {
    setKnownPeers((prev) => {
      const next = conversations.map((conversation) => conversation.user)
      const same = prev.length === next.length && prev.every((person, index) => {
        const other = next[index]
        return person.id === other.id &&
          person.username === other.username &&
          person.displayName === other.displayName &&
          person.avatarUrl === other.avatarUrl
      })
      return same ? prev : next
    })
  }, [conversations])

  const actionsValue = useMemo<AppActions>(() => ({
    socket,
    favorites,
    toggleFavorite,
    addFriend,
    acceptRequest,
    declineRequest,
    removeFriend,
    deleteDmConversation,
    sendDm,
    editDm,
    deleteDm,
    sendGroupDm,
    editGroupDm,
    deleteGroupDm,
    markDmRead,
    markGroupDmRead,
    markDiscussionRead,
    setActiveDm,
    setActiveGroupDm,
    setActiveDiscussion,
    notifyDmTyping,
    notifyGroupDmTyping,
    setFriendNickname,
    setStatus,
    dismissMessageToast,
  }), [
    socket, favorites, toggleFavorite, addFriend, acceptRequest, declineRequest,
    removeFriend, deleteDmConversation, sendDm, editDm, deleteDm, sendGroupDm,
    editGroupDm, deleteGroupDm, markDmRead, markGroupDmRead, markDiscussionRead,
    setActiveDm, setActiveGroupDm, setActiveDiscussion, notifyDmTyping,
    notifyGroupDmTyping, setFriendNickname, setStatus, dismissMessageToast,
  ])

  const presenceValue = useMemo<AppPresence>(() => ({
    online,
    friends,
    nameOf,
    nicknames,
    statusOf,
    lastSeenAtOf,
  }), [online, friends, nameOf, nicknames, statusOf, lastSeenAtOf])

  const knownValue = useMemo<AppKnownUsers>(
    () => ({ users: knownUserMap, peers: knownPeers }),
    [knownUserMap, knownPeers]
  )

  const groupsValue = useMemo<AppGroups>(() => ({
    groupDms,
    unreadGroupDms,
    reloadGroupDms: loadGroupDms,
  }), [groupDms, unreadGroupDms, loadGroupDms])

  return (
    <KnownUsersCtx.Provider value={knownValue}>
      <PresenceCtx.Provider value={presenceValue}>
        <GroupsCtx.Provider value={groupsValue}>
          <ActionsCtx.Provider value={actionsValue}>
            <Ctx.Provider value={value}>{children}</Ctx.Provider>
          </ActionsCtx.Provider>
        </GroupsCtx.Provider>
      </PresenceCtx.Provider>
    </KnownUsersCtx.Provider>
  )
}

// Подпись «был 3 минуты назад». Отдельным хуком, а не полем контекста: она зависит
// от текущего времени, и компонент, который её показывает, обязан перерисовываться
// раз в полминуты. Раньше тик жил в самом провайдере — и перерисовывал ВСЕ 40+
// компонентов, читающих AppData, хотя относительное время показывают девять.
// Теперь на часы подписан только тот, кто позвал этот хук.
export function useLastSeenLabel(): (id: string, fallback?: string | null) => string {
  const { lastSeenAtOf } = useAppData()
  const now = useClock()
  return useCallback(
    (id: string, fallback?: string | null) => formatLastSeen(lastSeenAtOf(id, fallback), now),
    [lastSeenAtOf, now]
  )
}

// Напоминания о событиях, которые ещё не начались. Отсев по времени — тоже подписка
// на часы: список обязан гаснуть сам, даже если ничего больше не происходит. Раньше
// он считался в провайдере и тянул за собой перерисовку всего приложения.
export function useActiveEventReminders(): EventReminder[] {
  const { eventReminders } = useAppData()
  const now = useClock()
  return useMemo(
    () => eventReminders.filter((r) => new Date(r.startAt).getTime() > now),
    [eventReminders, now]
  )
}

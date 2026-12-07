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
import { activate as e2eeActivate, configure as e2eeConfigure, encryptDmContent, decryptDmContent, decryptList, getStatus as getE2eeStatus, isEncrypted } from '../lib/crypto/e2ee'
import { formatLastSeen } from '../lib/format'
import { attachmentPreview } from '../lib/messagePreview'
import { playNotification } from '../lib/sounds'
import { setTabBadge } from '../lib/platform/tabBadge'
import {
  appIsInFocus,
  desktopNotificationsAvailable,
  showDesktopToast,
} from '../lib/platform/desktopNotifications'
import { useAppCtx } from './AppContext'
import { useClock } from './Clock'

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

// Больше трёх плашек разом закрывают собой интерфейс, ради которого их и показывают.
const MAX_MESSAGE_TOASTS = 3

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

    // Сообщаем серверу, активно ли приложение (видимо ли). На мобилке свёрнутый WebView ещё
    // висит подключённым, поэтому пуш сервер шлёт по «нет активного устройства», а не «оффлайн».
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

    sock.on('server_updated', (data: Partial<Community> & { serverId: string }) => {
      setServers((prev) => prev.map((s) => (s.id === data.serverId ? { ...s, ...data } : s)))
    })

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

    // избранное изменилось на другой вкладке/устройстве этого же пользователя — перечитать.
    sock.on('favorites_update', refetchFavorites)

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

    reload()
    void loadBlocks(loadController.signal)
    void loadNicknames(loadController.signal)

    return () => {
      loadController.abort()
      document.removeEventListener('visibilitychange', emitAppState)
      sock.off('connect', onConnect)
      sock.off('disconnect', onSocketDisconnect)
      sock.off('connect_error', onSocketConnectError)
      sock.off('presence', onPresence)
      sock.off('presence_delta', onPresenceDelta)
      sock.off('presence_last_seen', onPresenceLastSeen)
      sock.off('voice_state')
      sock.off('dm_message')
      sock.off('dm_message_updated')
      sock.off('group_dm_message')
      sock.off('group_dm_message_updated')
      sock.off('group_dm_update')
      sock.off('discussion_activity')
      sock.off('friend_request')
      sock.off('friend_update')
      sock.off('dm_conversation_deleted')
      sock.off('server_updated')
      sock.off('announcement_new')
      sock.off('security_alert')
      sock.off('account_password_reset')
      sock.off('event_reminder')
      sock.off('favorites_update', refetchFavorites)
      sock.off('server_access_revoked', onServerAccessRevoked)
      sock.off('server_kicked', onServerAccessRevoked)
      sock.off('server_structure_changed', loadServers)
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

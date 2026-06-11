import { useEffect, useRef, useState, Fragment, type FormEvent, type ChangeEvent, type ClipboardEvent } from 'react'
import { api, fileUrl } from '../lib/api'
import { downscaleImage } from '../lib/image'
import { connectSocket, getSocket, disconnectSocket } from '../lib/socket'
import { useVoice } from '../lib/useVoice'

interface NamedUser {
  id: string
  username: string
  displayName?: string | null
  lastSeenAt?: string | null
}
interface User {
  id: string
  username: string
  displayName?: string | null
  isAdmin?: boolean
}
interface Channel {
  id: string
  name: string
  type: string
}
interface Server {
  id: string
  name: string
  ownerId: string
  channels: Channel[]
  members: NamedUser[]
}
interface Attachment {
  url: string
  name: string
  type: string
  size: number
}
interface Message {
  id: string
  content: string
  channelId: string
  createdAt: string
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  author: NamedUser
}
interface VoiceMember {
  socketId: string
  userId: string
  username: string
  displayName?: string | null
}
type VoiceState = Record<string, VoiceMember[]>

interface AdminUser {
  id: string
  username: string
  createdAt: string
  _count: { messages: number; ownedServers: number; memberships: number }
}

type Friend = NamedUser
interface FriendRequest {
  id: string
  user: NamedUser
}
interface Conversation {
  user: NamedUser
  lastContent: string
  lastAt: string
}
interface DMMessage {
  id: string
  content: string
  createdAt: string
  senderId: string
  recipientId?: string
  sender: NamedUser
}

type ModalType =
  | 'server'
  | 'channel'
  | 'join'
  | 'invite'
  | 'deleteServer'
  | 'renameServer'
  | 'channelSettings'
  | 'adminUsers'
  | 'changePassword'
  | 'settings'

// Набор смайлов для быстрой вставки
const EMOJIS = ['😀','😂','😅','😊','😍','😎','🤔','😢','😡','👍','👎','🙏','🔥','🎉','❤️','💯','✅','❌','👀','🚀','🥳','😴','🤝','💪','🙌','🤩','😜','😱','🤯','🫡','👋','🍕','☕','🎮','😭','🥺','😉','🤣','💀','✨']

interface Props {
  token: string
  user: User
  onLogout: () => void
  onUserUpdate: (user: User) => void
}

function avatarColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash)
  return `hsl(${Math.abs(hash) % 360}, 60%, 50%)`
}
function initial(name: string): string {
  return name.slice(0, 1).toUpperCase()
}
function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}
function formatDate(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Сегодня'
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`
}
// Имя для отображения: ник, если задан, иначе логин
function displayOf(u: { username: string; displayName?: string | null }): string {
  return u.displayName || u.username
}
// «Был(а) в сети» — относительное время
function formatLastSeen(iso?: string | null): string {
  if (!iso) return 'не в сети'
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return 'был(а) только что'
  const min = Math.floor(sec / 60)
  if (min < 60) return `был(а) ${min} мин назад`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `был(а) ${hr} ч назад`
  const d = new Date(iso)
  const yest = new Date()
  yest.setDate(yest.getDate() - 1)
  if (d.toDateString() === yest.toDateString()) return 'был(а) вчера'
  return 'был(а) ' + d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
}

export default function Chat({ token, user, onLogout, onUserUpdate }: Props) {
  const [servers, setServers] = useState<Server[]>([])
  const [activeServerId, setActiveServerId] = useState<string | null>(null)
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [onlineUsers, setOnlineUsers] = useState<User[]>([])
  const [text, setText] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false) // мобильное боковое меню (каналы)
  const [membersOpen, setMembersOpen] = useState(false) // мобильная панель участников (выезжает справа)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [settingsChannel, setSettingsChannel] = useState<Channel | null>(null)

  // Вложение, готовое к отправке + статус загрузки
  const [pendingFile, setPendingFile] = useState<Attachment | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Голос + выбранные устройства звука (запоминаем в localStorage)
  const [voiceState, setVoiceState] = useState<VoiceState>({})
  const [voiceChannelId, setVoiceChannelId] = useState<string | null>(null)
  const [micId, setMicId] = useState<string>(() => localStorage.getItem('micId') || '')
  const [spkId, setSpkId] = useState<string>(() => localStorage.getItem('spkId') || '')
  const { muted, toggleMute, micError, audioContainerRef, speaking } = useVoice(
    voiceChannelId,
    token,
    micId || undefined,
    spkId || undefined
  )

  // Звонки 1-на-1 (голос): callPeer — с кем звонок; статус; входящий звонок; короткая заметка
  const [callPeer, setCallPeer] = useState<Friend | null>(null)
  const [callStatus, setCallStatus] = useState<'outgoing' | 'active' | null>(null)
  const [incomingCall, setIncomingCall] = useState<{ from: NamedUser; room: string } | null>(null)
  const [callNote, setCallNote] = useState('')

  // «Печатает…»: scope ('channel:<id>' | 'dm:<userId>') -> { userId: имя }
  const [typing, setTyping] = useState<Record<string, Record<string, string>>>({})
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const typingSentRef = useRef(0)

  // Модальные окна
  const [modal, setModal] = useState<ModalType | null>(null)
  const [modalValue, setModalValue] = useState('')
  const [modalError, setModalError] = useState('')
  const [channelType, setChannelType] = useState<'text' | 'voice'>('text')
  const [inviteCode, setInviteCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]) // список для панели «Пользователи»
  const [pwCurrent, setPwCurrent] = useState('') // смена пароля
  const [pwNew, setPwNew] = useState('')
  const [pwOk, setPwOk] = useState(false)

  // Домашний экран: друзья + личные сообщения
  const [view, setView] = useState<'home' | 'server'>('home') // новички стартуют на «Друзья»
  const [friends, setFriends] = useState<Friend[]>([])
  const [incoming, setIncoming] = useState<FriendRequest[]>([])
  const [outgoing, setOutgoing] = useState<FriendRequest[]>([])
  const [addFriendName, setAddFriendName] = useState('')
  const [addFriendMsg, setAddFriendMsg] = useState('')
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeDmUserId, setActiveDmUserId] = useState<string | null>(null)
  const [dmMessages, setDmMessages] = useState<DMMessage[]>([])
  const [dmText, setDmText] = useState('')

  // Настройки: устройства звука + смена ника
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([])
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([])
  const [nickInput, setNickInput] = useState('')
  const [settingsMsg, setSettingsMsg] = useState('')

  // Непрочитанное (счётчики по каналам/личке), хранится на сервере (ReadState)
  const [unreadChannels, setUnreadChannels] = useState<Record<string, number>>({})
  const [unreadDms, setUnreadDms] = useState<Record<string, number>>({})

  const bottomRef = useRef<HTMLDivElement>(null)
  const dmBottomRef = useRef<HTMLDivElement>(null)
  // Что сейчас открыто — чтобы сокет-слушатели (созданы один раз) понимали, считать ли непрочитанным
  const focusRef = useRef<{ view: 'home' | 'server'; channelId: string | null; dmId: string | null }>({
    view: 'home',
    channelId: null,
    dmId: null
  })

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null
  const activeChannel = activeServer?.channels.find((c) => c.id === activeChannelId) ?? null
  const voiceChannelName = servers.flatMap((s) => s.channels).find((c) => c.id === voiceChannelId)?.name ?? ''
  const isOwner = !!activeServer && activeServer.ownerId === user.id
  const isAdmin = !!user.isAdmin
  const canManage = isOwner || isAdmin // владелец сервера или глобальный админ

  const onlineIds = new Set(onlineUsers.map((u) => u.id))
  // Участники активного сервера, разбитые на «в сети» / «не в сети» (по глобальному presence).
  // Так в панели справа видны только члены ЭТОГО сервера, а не все онлайн подряд.
  const byName = (a: NamedUser, b: NamedUser) => displayOf(a).localeCompare(displayOf(b), 'ru')
  const serverMembers = activeServer?.members ?? []
  const onlineMembers = serverMembers.filter((m) => onlineIds.has(m.id)).sort(byName)
  const offlineMembers = serverMembers.filter((m) => !onlineIds.has(m.id)).sort(byName)
  const activeDmUser = activeDmUserId
    ? friends.find((f) => f.id === activeDmUserId) ??
      conversations.find((c) => c.user.id === activeDmUserId)?.user ??
      null
    : null
  const activeDmIsFriend = !!activeDmUserId && friends.some((f) => f.id === activeDmUserId)

  // 1) Сокет: онлайн + голос + личка/друзья; грузим серверы и данные «Друзья»
  useEffect(() => {
    const socket = connectSocket(token)
    socket.on('presence', (list: User[]) => setOnlineUsers(list))
    socket.on('voice_state', (state: VoiceState) => setVoiceState(state))

    // Личка: новое сообщение — в открытый диалог, иначе считаем непрочитанным
    socket.on('dm_message', (m: DMMessage) => {
      const otherId = m.senderId === user.id ? m.recipientId : m.senderId
      if (!otherId) return
      const f = focusRef.current
      const isOpen = f.view === 'home' && f.dmId === otherId
      if (isOpen) {
        setDmMessages((prev) => [...prev, m])
        if (m.senderId !== user.id) api.markRead('dm', otherId, token).catch(() => {})
      } else if (m.senderId !== user.id) {
        setUnreadDms((prev) => ({ ...prev, [otherId]: (prev[otherId] || 0) + 1 }))
      }
      // Сразу поднимаем/добавляем диалог в список (не ждём перезагрузки страницы).
      // При входящем m.sender — это и есть собеседник.
      if (m.senderId !== user.id) {
        setConversations((prev) => [
          { user: m.sender, lastContent: m.content, lastAt: m.createdAt },
          ...prev.filter((c) => c.user.id !== m.sender.id)
        ])
      }
      loadConversations()
    })
    // Активность в каналах сервера — для индикатора непрочитанного в неоткрытых каналах
    socket.on('channel_activity', (a: { channelId: string; authorId: string }) => {
      if (a.authorId === user.id) return
      const f = focusRef.current
      if (f.view === 'server' && f.channelId === a.channelId) return // открыт — читаем
      setUnreadChannels((prev) => ({ ...prev, [a.channelId]: (prev[a.channelId] || 0) + 1 }))
    })
    // Друзья: заявки/изменения — перезагружаем списки
    socket.on('friend_request', () => {
      loadFriends()
      loadRequests()
    })
    socket.on('friend_update', () => {
      loadFriends()
      loadRequests()
      loadConversations()
    })

    // --- Звонки ---
    socket.on('call_ringing', ({ room }: { room: string }) => setVoiceChannelId(room)) // зашли в комнату, ждём ответа
    socket.on('call_accepted', () => setCallStatus('active'))
    socket.on('call_declined', () => {
      endCallLocal()
      setCallNote('Звонок отклонён')
    })
    socket.on('call_unavailable', () => {
      endCallLocal()
      setCallNote('Пользователь не в сети')
    })
    socket.on('incoming_call', (payload: { from: NamedUser; room: string }) => setIncomingCall(payload))
    socket.on('call_canceled', () => setIncomingCall(null))
    socket.on('call_ended', () => endCallLocal())

    // «Печатает…»
    socket.on('typing', ({ channelId, userId, name }: { channelId: string; userId: string; name: string }) =>
      addTyping('channel:' + channelId, userId, name)
    )
    socket.on('dm_typing', ({ fromUserId, name }: { fromUserId: string; name: string }) =>
      addTyping('dm:' + fromUserId, fromUserId, name)
    )

    api.getServers(token).then((data) => {
      const list: Server[] = data.servers
      setServers(list)
      const firstServer = list[0]
      if (firstServer) {
        setActiveServerId(firstServer.id)
        const firstText = firstServer.channels.find((c) => c.type !== 'voice') ?? firstServer.channels[0]
        setActiveChannelId(firstText?.id ?? null)
      }
    })
    loadFriends()
    loadRequests()
    loadConversations()
    api
      .getUnread(token)
      .then((d) => {
        setUnreadChannels(d.channels || {})
        setUnreadDms(d.dms || {})
      })
      .catch(() => {})
    return () => disconnectSocket()
  }, [token])

  // Что открыто сейчас — для сокет-слушателей (чтобы не считать открытый чат непрочитанным)
  useEffect(() => {
    focusRef.current = { view, channelId: activeChannelId, dmId: activeDmUserId }
  }, [view, activeChannelId, activeDmUserId])

  // Короткая заметка о звонке («отклонён»/«не в сети») гаснет сама
  useEffect(() => {
    if (!callNote) return
    const t = setTimeout(() => setCallNote(''), 4000)
    return () => clearTimeout(t)
  }, [callNote])

  // История лички + отметка «прочитано» при выборе диалога
  useEffect(() => {
    if (!activeDmUserId) {
      setDmMessages([])
      return
    }
    const dmId = activeDmUserId
    api
      .getDmMessages(dmId, token)
      .then((d) => setDmMessages(d.messages))
      .catch(() => setDmMessages([]))
    api.markRead('dm', dmId, token).catch(() => {})
    setUnreadDms((prev) => {
      if (!prev[dmId]) return prev
      const next = { ...prev }
      delete next[dmId]
      return next
    })
  }, [activeDmUserId, token])

  // Автопрокрутка лички вниз
  useEffect(() => {
    dmBottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [dmMessages])

  // 2) Текстовый канал: история + комната + подписка на новые сообщения
  useEffect(() => {
    if (!activeChannelId) {
      setMessages([])
      return
    }
    const socket = getSocket()
    if (!socket) return

    api
      .getMessages(activeChannelId, token)
      .then((data) => setMessages(data.messages))
      .catch(() => setMessages([]))

    socket.emit('join_channel', activeChannelId)

    function onNew(msg: Message) {
      if (msg.channelId !== activeChannelId) return
      setMessages((prev) => [...prev, msg])
      const f = focusRef.current
      if (f.view === 'server' && f.channelId === activeChannelId && msg.author.id !== user.id) {
        api.markRead('channel', activeChannelId, token).catch(() => {})
      }
    }
    function onDeleted(payload: { id: string; channelId: string }) {
      if (payload.channelId === activeChannelId) setMessages((prev) => prev.filter((m) => m.id !== payload.id))
    }
    socket.on('new_message', onNew)
    socket.on('message_deleted', onDeleted)
    return () => {
      socket.off('new_message', onNew)
      socket.off('message_deleted', onDeleted)
    }
  }, [activeChannelId, token])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Отмечаем открытый канал прочитанным (на сервере) и убираем его значок непрочитанного
  useEffect(() => {
    if (view !== 'server' || !activeChannelId) return
    const cid = activeChannelId
    api.markRead('channel', cid, token).catch(() => {})
    setUnreadChannels((prev) => {
      if (!prev[cid]) return prev
      const next = { ...prev }
      delete next[cid]
      return next
    })
  }, [view, activeChannelId, token])

  async function refreshServers(): Promise<Server[]> {
    const data = await api.getServers(token)
    setServers(data.servers)
    return data.servers
  }

  function selectServer(server: Server) {
    setView('server')
    setActiveServerId(server.id)
    const firstText = server.channels.find((c) => c.type !== 'voice') ?? server.channels[0]
    setActiveChannelId(firstText?.id ?? null)
  }

  // --- Друзья и личка ---
  async function loadFriends() {
    try {
      const d = await api.listFriends(token)
      setFriends(d.friends)
    } catch {
      /* игнор */
    }
  }
  async function loadRequests() {
    try {
      const d = await api.listFriendRequests(token)
      setIncoming(d.incoming)
      setOutgoing(d.outgoing)
    } catch {
      /* игнор */
    }
  }
  async function loadConversations() {
    try {
      const d = await api.listConversations(token)
      setConversations(d.conversations)
    } catch {
      /* игнор */
    }
  }

  function openHome() {
    setView('home')
    setActiveDmUserId(null)
    setSidebarOpen(false)
  }
  function openDm(id: string) {
    setView('home')
    setActiveDmUserId(id)
    setSidebarOpen(false)
  }

  async function addFriend(e: FormEvent) {
    e.preventDefault()
    const name = addFriendName.trim()
    if (!name) return
    setAddFriendMsg('')
    try {
      const res = await api.sendFriendRequest(name, token)
      setAddFriendName('')
      setAddFriendMsg(res.status === 'accepted' ? `Теперь вы друзья с ${name} ✓` : `Заявка отправлена: ${name} ✓`)
      loadFriends()
      loadRequests()
    } catch (err) {
      setAddFriendMsg(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function acceptRequest(id: string) {
    try {
      await api.acceptFriendRequest(id, token)
      loadFriends()
      loadRequests()
    } catch {
      /* игнор */
    }
  }
  async function declineRequest(id: string) {
    try {
      await api.declineFriendRequest(id, token)
      loadRequests()
    } catch {
      /* игнор */
    }
  }
  async function removeFriendFn(id: string) {
    if (!window.confirm('Удалить из друзей?')) return
    try {
      await api.removeFriend(id, token)
      loadFriends()
      loadConversations()
    } catch {
      /* игнор */
    }
  }
  function sendDm(e: FormEvent) {
    e.preventDefault()
    const content = dmText.trim()
    if (!content || !activeDmUserId) return
    getSocket()?.emit('dm_send', { recipientId: activeDmUserId, content })
    // Сразу показываем диалог в списке слева (даже если это первое сообщение)
    if (activeDmUser) {
      const peer = activeDmUser
      setConversations((prev) => [
        { user: peer, lastContent: content, lastAt: new Date().toISOString() },
        ...prev.filter((c) => c.user.id !== peer.id)
      ])
    }
    setDmText('')
    setEmojiOpen(false)
  }

  // «Печатает…»: добавить/обновить запись + автоудаление через 4с
  function addTyping(scope: string, userId: string, name: string) {
    if (userId === user.id) return
    setTyping((prev) => ({ ...prev, [scope]: { ...(prev[scope] || {}), [userId]: name } }))
    const key = scope + '|' + userId
    clearTimeout(typingTimers.current[key])
    typingTimers.current[key] = setTimeout(() => {
      setTyping((prev) => {
        const s = { ...(prev[scope] || {}) }
        delete s[userId]
        return { ...prev, [scope]: s }
      })
    }, 4000)
  }
  // Сообщить «я печатаю» (не чаще раза в 2.5с)
  function notifyTyping(kind: 'channel' | 'dm') {
    const now = Date.now()
    if (now - typingSentRef.current < 2500) return
    typingSentRef.current = now
    const s = getSocket()
    if (kind === 'channel' && activeChannelId) s?.emit('typing', { channelId: activeChannelId })
    else if (kind === 'dm' && activeDmUserId) s?.emit('dm_typing', { toUserId: activeDmUserId })
  }
  // Текст индикатора «печатает» для области (канал/диалог)
  function typingText(scope: string): string {
    const names = Object.values(typing[scope] || {})
    if (names.length === 0) return ''
    if (names.length === 1) return `${names[0]} печатает…`
    if (names.length === 2) return `${names[0]} и ${names[1]} печатают…`
    return 'Несколько человек печатают…'
  }

  // Голос: просто меняем состояние — всю работу (микрофон, WebRTC, join/leave) делает useVoice
  function joinVoice(channelId: string) {
    getSocket()?.emit('voice_join', channelId) // presence-значки «кто в голосе»
    setVoiceChannelId(channelId)
  }
  function leaveVoice() {
    getSocket()?.emit('voice_leave')
    setVoiceChannelId(null)
  }

  // --- Звонки друзьям (голос) ---
  function endCallLocal() {
    setVoiceChannelId(null)
    setCallPeer(null)
    setCallStatus(null)
  }
  function startCall(peer: Friend) {
    if (voiceChannelId) leaveVoice() // выйти из голосового канала/звонка, если был
    getSocket()?.emit('call_invite', { toUserId: peer.id })
    setCallPeer(peer)
    setCallStatus('outgoing')
    setCallNote('')
    setView('home')
    setActiveDmUserId(peer.id) // открыть диалог — там покажется большое окно звонка
  }
  function acceptCall() {
    if (!incomingCall) return
    const { from, room } = incomingCall
    setVoiceChannelId(room)
    setCallPeer(from)
    setCallStatus('active')
    getSocket()?.emit('call_accept', { toUserId: from.id })
    setIncomingCall(null)
    setView('home')
    setActiveDmUserId(from.id) // открыть диалог со звонящим
  }
  function declineCall() {
    if (!incomingCall) return
    getSocket()?.emit('call_decline', { toUserId: incomingCall.from.id })
    setIncomingCall(null)
  }
  function hangUp() {
    if (callPeer) getSocket()?.emit(callStatus === 'outgoing' ? 'call_cancel' : 'call_end', { toUserId: callPeer.id })
    endCallLocal()
  }

  async function deleteServer() {
    if (!activeServerId) return
    try {
      await api.deleteServer(activeServerId, token)
      const list = await refreshServers()
      const first = list[0] ?? null
      if (first) {
        setActiveServerId(first.id)
        setActiveChannelId(first.channels.find((c) => c.type !== 'voice')?.id ?? first.channels[0]?.id ?? null)
      } else {
        setActiveServerId(null)
        setActiveChannelId(null)
      }
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось удалить сервер')
    }
  }

  function openServerRename() {
    if (!activeServer) return
    setModalValue(activeServer.name)
    setModalError('')
    setModal('renameServer')
  }
  function openChannelSettings(c: Channel) {
    setSettingsChannel(c)
    setModalValue(c.name)
    setModalError('')
    setModal('channelSettings')
  }

  async function renameServer() {
    if (!activeServerId) return
    const name = modalValue.trim()
    if (!name) return
    try {
      await api.renameServer(activeServerId, name, token)
      await refreshServers()
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function renameChannel() {
    if (!settingsChannel) return
    const name = modalValue.trim()
    if (!name) return
    try {
      await api.renameChannel(settingsChannel.id, name, token)
      await refreshServers()
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function clearChannel() {
    if (!settingsChannel) return
    try {
      await api.clearChannelMessages(settingsChannel.id, token)
      if (settingsChannel.id === activeChannelId) setMessages([])
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }
  async function deleteChannel() {
    if (!settingsChannel) return
    const delId = settingsChannel.id
    try {
      await api.deleteChannel(delId, token)
      const list = await refreshServers()
      if (delId === activeChannelId) {
        const srv = list.find((s) => s.id === activeServerId)
        const next = srv?.channels.find((c) => c.type !== 'voice') ?? srv?.channels[0]
        setActiveChannelId(next?.id ?? null)
      }
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось')
    }
  }

  function closeModal() {
    setModal(null)
    setModalValue('')
    setModalError('')
    setInviteCode('')
    setCopied(false)
    setSettingsChannel(null)
    setPwCurrent('')
    setPwNew('')
    setPwOk(false)
    setSettingsMsg('')
  }

  async function openModal(type: ModalType) {
    setModalValue('')
    setModalError('')
    setInviteCode('')
    setCopied(false)
    setChannelType('text')
    setPwCurrent('')
    setPwNew('')
    setPwOk(false)
    setModal(type)
    if (type === 'invite' && activeServerId) {
      try {
        const res = await api.createInvite(activeServerId, token)
        setInviteCode(res.code)
      } catch (err) {
        setModalError(err instanceof Error ? err.message : 'Не удалось создать приглашение')
      }
    } else if (type === 'adminUsers') {
      try {
        const res = await api.adminListUsers(token)
        setAdminUsers(res.users)
      } catch (err) {
        setModalError(err instanceof Error ? err.message : 'Не удалось загрузить пользователей')
      }
    } else if (type === 'settings') {
      setNickInput(user.displayName || '')
      setSettingsMsg('')
      loadAudioDevices()
    }
  }

  async function submitModal(e: FormEvent) {
    e.preventDefault()
    const value = modalValue.trim()
    if (!value) return
    setModalError('')
    try {
      if (modal === 'server') {
        const { server } = await api.createServer(value, token)
        await refreshServers()
        setActiveServerId(server.id)
        setActiveChannelId(server.channels[0]?.id ?? null)
      } else if (modal === 'channel' && activeServerId) {
        await api.createChannel(activeServerId, value, token, channelType)
        await refreshServers()
      } else if (modal === 'join') {
        const { server } = await api.joinByCode(value, token)
        await refreshServers()
        if (server) {
          setActiveServerId(server.id)
          setActiveChannelId(server.channels[0]?.id ?? null)
        }
      }
      closeModal()
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не получилось')
    }
  }

  function copyInvite() {
    navigator.clipboard.writeText(inviteCode).then(() => setCopied(true))
  }

  // Заливаем файл на сервер (картинки предварительно ужимаем), метаданные кладём в pendingFile
  async function uploadAttachment(file: File) {
    setUploadError('')
    setUploading(true)
    try {
      const prepared = await downscaleImage(file)
      const res = await api.uploadFile(prepared, token)
      setPendingFile(res)
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Не удалось загрузить файл')
    } finally {
      setUploading(false)
    }
  }
  function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // позволяем выбрать тот же файл снова
    if (file) uploadAttachment(file)
  }
  // Вставка картинки из буфера (Ctrl+V) — например скриншот
  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    const items = e.clipboardData?.items
    if (!items) return
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const file = it.getAsFile()
        if (file) {
          e.preventDefault()
          uploadAttachment(file)
        }
        return
      }
    }
  }
  function cancelAttachment() {
    setPendingFile(null)
    setUploadError('')
  }

  // Удалить сообщение (своё — сразу; чужое, как админ — с подтверждением). Удаление
  // прилетит всем в канале через событие message_deleted.
  function deleteMessage(m: Message) {
    const mine = m.author.id === user.id
    if (!mine && !window.confirm('Удалить это сообщение?')) return
    getSocket()?.emit('delete_message', { messageId: m.id })
  }

  // Удалить пользователя (только админ). Сносит его серверы и сообщения.
  async function deleteUser(id: string, username: string) {
    if (!window.confirm(`Удалить пользователя «${username}» со всеми его серверами и сообщениями? Это необратимо.`)) return
    setModalError('')
    try {
      await api.adminDeleteUser(id, token)
      setAdminUsers((prev) => prev.filter((u) => u.id !== id))
      await refreshServers() // вдруг удалили владельца видимого сервера
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось удалить пользователя')
    }
  }

  // Сменить свой пароль (нужен текущий для подтверждения)
  async function changePassword() {
    if (pwNew.length < 6) {
      setModalError('Новый пароль — минимум 6 символов')
      return
    }
    setModalError('')
    try {
      await api.changePassword(pwCurrent, pwNew, token)
      setPwOk(true)
      setPwCurrent('')
      setPwNew('')
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Не удалось сменить пароль')
    }
  }

  // --- Настройки ---
  async function loadAudioDevices() {
    try {
      // Кратко берём микрофон, чтобы получить названия устройств (без доступа они пустые)
      await navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((s) => s.getTracks().forEach((t) => t.stop()))
        .catch(() => {})
      const devices = await navigator.mediaDevices.enumerateDevices()
      setAudioInputs(devices.filter((d) => d.kind === 'audioinput'))
      setAudioOutputs(devices.filter((d) => d.kind === 'audiooutput'))
    } catch {
      /* устройства недоступны — оставим пусто */
    }
  }
  function pickMic(id: string) {
    setMicId(id)
    if (id) localStorage.setItem('micId', id)
    else localStorage.removeItem('micId')
  }
  function pickSpk(id: string) {
    setSpkId(id)
    if (id) localStorage.setItem('spkId', id)
    else localStorage.removeItem('spkId')
  }
  async function saveDisplayName() {
    setSettingsMsg('')
    try {
      const d = await api.changeDisplayName(nickInput.trim(), token)
      onUserUpdate(d.user)
      setSettingsMsg('Ник сохранён ✓')
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Не удалось сохранить ник')
    }
  }

  function send(e: FormEvent) {
    e.preventDefault()
    const content = text.trim()
    if ((!content && !pendingFile) || !activeChannelId) return
    getSocket()?.emit('send_message', {
      channelId: activeChannelId,
      content,
      attachment: pendingFile ?? undefined
    })
    setText('')
    setPendingFile(null)
    setUploadError('')
    setEmojiOpen(false)
  }

  const modalTitle =
    modal === 'server' ? 'Новый сервер' : modal === 'channel' ? 'Новый канал' : modal === 'join' ? 'Войти по коду' : ''

  return (
    <div
      className={
        'chat' +
        (sidebarOpen ? ' sidebar-open' : '') +
        (membersOpen && view === 'server' ? ' members-open' : '')
      }
    >
      {/* Затемнение позади выезжающих панелей (только на телефоне) */}
      <div
        className="mobile-overlay"
        onClick={() => {
          setSidebarOpen(false)
          setMembersOpen(false)
        }}
      />

      {/* Колонка серверов */}
      <aside className="servers-rail">
        <button
          className={'server-icon home' + (view === 'home' ? ' active' : '')}
          title="Друзья и личные сообщения"
          onClick={openHome}
        >
          🏠
          {Object.keys(unreadDms).length > 0 && <span className="rail-unread" />}
        </button>
        <div className="rail-divider" />
        {servers.map((s) => {
          const unread = s.channels.some((c) => unreadChannels[c.id])
          return (
            <button
              key={s.id}
              className={'server-icon' + (view === 'server' && s.id === activeServerId ? ' active' : '')}
              title={s.name}
              onClick={() => selectServer(s)}
            >
              {initial(s.name)}
              {unread && <span className="rail-unread" />}
            </button>
          )
        })}
        <button className="server-icon add" title="Создать или войти в сервер" onClick={() => openModal('server')}>
          +
        </button>
      </aside>

      {/* Колонка каналов */}
      <nav className="channels">
        {view === 'server' ? (
          <>
        <div className="server-name">
          <span className="server-name-text">{activeServer?.name ?? 'RuDiscord'}</span>
          {activeServer && (
            <div className="server-actions">
              <button className="icon-btn" title="Пригласить" onClick={() => openModal('invite')}>
                🔗
              </button>
              <button className="icon-btn" title="Создать канал" onClick={() => openModal('channel')}>
                +
              </button>
              {canManage && (
                <>
                  <button className="icon-btn" title="Переименовать сервер" onClick={openServerRename}>
                    ✎
                  </button>
                  <button className="icon-btn danger" title="Удалить сервер" onClick={() => openModal('deleteServer')}>
                    🗑
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <div className="channel-list">
          {activeServer?.channels.map((c) => {
            const gear = canManage ? (
              <button className="channel-gear" title="Настройки канала" onClick={() => openChannelSettings(c)}>
                ⚙
              </button>
            ) : null
            if (c.type === 'voice') {
              const members = voiceState[c.id] ?? []
              const here = c.id === voiceChannelId
              return (
                <div key={c.id} className="voice-group">
                  <div className="channel-row">
                    <button
                      className={'channel voice' + (here ? ' active' : '')}
                      onClick={() => {
                        here ? leaveVoice() : joinVoice(c.id)
                        setSidebarOpen(false)
                      }}
                    >
                      <span className="vicon">🔊</span>
                      {c.name}
                    </button>
                    {gear}
                  </div>
                  {members.map((m) => (
                    <div className={'voice-member' + (speaking.has(m.username) ? ' speaking' : '')} key={m.socketId}>
                      <span className="vdot" />
                      {displayOf(m)}
                      {m.userId === user.id ? ' (ты)' : ''}
                    </div>
                  ))}
                </div>
              )
            }
            const unread = unreadChannels[c.id]
            return (
              <div key={c.id} className="channel-row">
                <button
                  className={'channel' + (c.id === activeChannelId ? ' active' : '') + (unread ? ' unread' : '')}
                  onClick={() => {
                    setActiveChannelId(c.id)
                    setSidebarOpen(false)
                  }}
                >
                  <span className="hash">#</span>
                  {c.name}
                  {unread ? <span className="unread-badge">{unread}</span> : null}
                </button>
                {gear}
              </div>
            )
          })}
        </div>
          </>
        ) : (
          <>
            <div className="server-name">
              <span className="server-name-text">Личные сообщения</span>
            </div>
            <div className="channel-list">
              <button
                className={'dm-home-btn' + (activeDmUserId === null ? ' active' : '')}
                onClick={() => {
                  setActiveDmUserId(null)
                  setSidebarOpen(false)
                }}
              >
                👋 Друзья
              </button>
              <div className="dm-section">Личные сообщения</div>
              {conversations.length === 0 && <div className="dm-empty">Здесь появятся чаты</div>}
              {conversations.map((c) => {
                const unread = unreadDms[c.user.id]
                return (
                  <button
                    key={c.user.id}
                    className={'dm-item' + (activeDmUserId === c.user.id ? ' active' : '') + (unread ? ' unread' : '')}
                    onClick={() => openDm(c.user.id)}
                  >
                    <div className="avatar small" style={{ background: avatarColor(displayOf(c.user)) }}>
                      {initial(displayOf(c.user))}
                      {onlineIds.has(c.user.id) && <span className="online-dot" />}
                    </div>
                    <span className="dm-item-name">{displayOf(c.user)}</span>
                    {unread ? <span className="unread-badge">{unread}</span> : null}
                  </button>
                )
              })}
            </div>
          </>
        )}

        {/* Панель голосового статуса */}
        {voiceChannelId && !callPeer && (
          <div className="voice-bar">
            <div className="voice-bar-info">
              <span className="voice-bar-status">{micError ? '⚠️ Нет микрофона' : '🔊 Голос подключён'}</span>
              <span className="voice-bar-channel">{voiceChannelName}</span>
            </div>
            {!micError && (
              <button
                className={'voice-mute' + (muted ? ' muted' : '')}
                onClick={toggleMute}
                title={muted ? 'Включить микрофон' : 'Выключить микрофон'}
              >
                {muted ? '🔇' : '🎤'}
              </button>
            )}
            <button className="voice-leave" onClick={leaveVoice} title="Выйти из голоса">
              Выйти
            </button>
          </div>
        )}

        {/* Плашка звонка в сайдбаре — только когда большое окно звонка НЕ открыто */}
        {callPeer && !(view === 'home' && activeDmUserId === callPeer.id) && (
          <div className={'voice-bar call-bar' + (speaking.has(callPeer.username) ? ' speaking' : '')}>
            <div className="voice-bar-info">
              <span className="voice-bar-status">
                {micError ? '⚠️ Нет микрофона' : callStatus === 'outgoing' ? '📞 Звоним…' : '🔊 В разговоре'}
              </span>
              <span className="voice-bar-channel">{displayOf(callPeer)}</span>
            </div>
            {!micError && callStatus === 'active' && (
              <button
                className={'voice-mute' + (muted ? ' muted' : '')}
                onClick={toggleMute}
                title={muted ? 'Включить микрофон' : 'Выключить микрофон'}
              >
                {muted ? '🔇' : '🎤'}
              </button>
            )}
            <button className="voice-leave" onClick={hangUp} title="Положить трубку">
              📵
            </button>
          </div>
        )}

        <div className="user-bar">
          <div className="avatar small" style={{ background: avatarColor(displayOf(user)) }}>
            {initial(displayOf(user))}
          </div>
          <span className="me">{displayOf(user)}</span>
          {isAdmin && (
            <span className="admin-badge" title="Глобальный администратор">
              admin
            </span>
          )}
          <button className="logout" onClick={() => openModal('settings')} title="Настройки">
            ⚙
          </button>
        </div>
      </nav>

      {/* Основная область — сообщения */}
      <main className="main">
        {view === 'server' ? (
          <>
        <header className="channel-header">
          <button
            className="menu-btn"
            onClick={() => {
              setSidebarOpen(true)
              setMembersOpen(false)
            }}
            title="Каналы"
          >
            ☰
          </button>
          <span className="hash">#</span>
          {activeChannel?.name ?? '—'}
          <button
            className="members-btn"
            onClick={() => {
              setMembersOpen(true)
              setSidebarOpen(false)
            }}
            title="Участники"
          >
            👥
          </button>
        </header>

        <div className="messages">
          {messages.length === 0 && (
            <div className="empty">Здесь пока пусто. Напиши первое сообщение! ✍️</div>
          )}
          {messages.map((m, i) => {
            const prev = messages[i - 1]
            const sameDay = prev && new Date(prev.createdAt).toDateString() === new Date(m.createdAt).toDateString()
            const showDate = !prev || !sameDay
            const grouped =
              !!prev &&
              prev.author.id === m.author.id &&
              !!sameDay &&
              new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60 * 1000

            return (
              <Fragment key={m.id}>
                {showDate && (
                  <div className="date-divider">
                    <span>{formatDate(m.createdAt)}</span>
                  </div>
                )}
                <div className={'message' + (grouped ? ' grouped' : '')}>
                  {grouped ? (
                    <div className="message-gutter">
                      <span className="hover-time">{formatTime(m.createdAt)}</span>
                    </div>
                  ) : (
                    <div className="avatar" style={{ background: avatarColor(displayOf(m.author)) }}>
                      {initial(displayOf(m.author))}
                    </div>
                  )}
                  <div className="message-body">
                    {!grouped && (
                      <div className="message-head">
                        <span className="author">{displayOf(m.author)}</span>
                        <span className="time">{formatTime(m.createdAt)}</span>
                      </div>
                    )}
                    {m.content && <div className="content">{m.content}</div>}
                    {m.attachmentUrl &&
                      (m.attachmentType?.startsWith('image/') ? (
                        <a
                          className="attachment-image-link"
                          href={fileUrl(m.attachmentUrl)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <img
                            className="attachment-image"
                            src={fileUrl(m.attachmentUrl)}
                            alt={m.attachmentName ?? ''}
                            loading="lazy"
                            decoding="async"
                          />
                        </a>
                      ) : (
                        <a className="attachment-file" href={fileUrl(m.attachmentUrl)} download={m.attachmentName ?? true}>
                          <span className="af-icon">📄</span>
                          <span className="af-meta">
                            <span className="af-name">{m.attachmentName ?? 'файл'}</span>
                            <span className="af-size">{formatSize(m.attachmentSize ?? 0)}</span>
                          </span>
                          <span className="af-download">⬇</span>
                        </a>
                      ))}
                  </div>
                  {(isAdmin || m.author.id === user.id) && (
                    <button className="message-delete" title="Удалить сообщение" onClick={() => deleteMessage(m)}>
                      🗑
                    </button>
                  )}
                </div>
              </Fragment>
            )
          })}
          <div ref={bottomRef} />
        </div>

        {typingText('channel:' + activeChannelId) && (
          <div className="typing-indicator">{typingText('channel:' + activeChannelId)}</div>
        )}
        <form className="composer" onSubmit={send}>
          {emojiOpen && (
            <div className="emoji-popup">
              {EMOJIS.map((e) => (
                <button type="button" key={e} className="emoji" onClick={() => setText((t) => t + e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
          {(pendingFile || uploading || uploadError) && (
            <div className="attachment-preview">
              {uploading ? (
                <span className="ap-info">Загрузка файла…</span>
              ) : uploadError ? (
                <span className="ap-error">⚠️ {uploadError}</span>
              ) : pendingFile ? (
                <>
                  {pendingFile.type.startsWith('image/') ? (
                    <img className="ap-thumb" src={fileUrl(pendingFile.url)} alt="" />
                  ) : (
                    <span className="ap-icon">📄</span>
                  )}
                  <span className="ap-name">{pendingFile.name}</span>
                  <span className="ap-size">{formatSize(pendingFile.size)}</span>
                </>
              ) : null}
              {!uploading && (
                <button type="button" className="ap-remove" onClick={cancelAttachment} title="Убрать">
                  ✕
                </button>
              )}
            </div>
          )}
          <input ref={fileInputRef} type="file" style={{ display: 'none' }} onChange={handleFilePick} />
          <button
            type="button"
            className="attach-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={!activeChannel || uploading}
            title="Прикрепить файл"
          >
            📎
          </button>
          <div className="composer-field">
            <input
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                notifyTyping('channel')
              }}
              onPaste={handlePaste}
              placeholder={activeChannel ? `Написать в #${activeChannel.name}` : 'Выбери канал'}
              disabled={!activeChannel}
            />
            <button
              type="button"
              className="emoji-toggle"
              onClick={() => setEmojiOpen((o) => !o)}
              disabled={!activeChannel}
              title="Эмодзи"
            >
              😀
            </button>
            <button
              type="submit"
              className="send-btn"
              disabled={!activeChannel || uploading || (!text.trim() && !pendingFile)}
              title="Отправить"
            >
              ➤
            </button>
          </div>
        </form>
          </>
        ) : activeDmUser ? (
          <>
            <header className="channel-header">
              <button className="menu-btn" onClick={() => setSidebarOpen(true)} title="Чаты">
                ☰
              </button>
              <div className="avatar small dm-head-avatar" style={{ background: avatarColor(displayOf(activeDmUser)) }}>
                {initial(displayOf(activeDmUser))}
              </div>
              <span className="dm-head-name">{displayOf(activeDmUser)}</span>
              <span className={'dm-head-status' + (onlineIds.has(activeDmUser.id) ? '' : ' offline')}>
                {onlineIds.has(activeDmUser.id) ? 'в сети' : formatLastSeen(activeDmUser.lastSeenAt)}
              </span>
              {activeDmIsFriend && !(callPeer && callPeer.id === activeDmUser.id) && (
                <button className="dm-call-btn" onClick={() => startCall(activeDmUser)} title="Позвонить">
                  📞
                </button>
              )}
            </header>
            {callPeer && callPeer.id === activeDmUser.id ? (
              <div className="call-screen">
                <div className="call-participants">
                  <div className="call-participant">
                    <div
                      className={'call-avatar-big' + (speaking.has(activeDmUser.username) ? ' speaking' : '')}
                      style={{ background: avatarColor(displayOf(activeDmUser)) }}
                    >
                      {initial(displayOf(activeDmUser))}
                    </div>
                    <span className="call-participant-name">{displayOf(activeDmUser)}</span>
                  </div>
                  <div className="call-participant">
                    <div
                      className={'call-avatar-big' + (speaking.has(user.username) ? ' speaking' : '')}
                      style={{ background: avatarColor(displayOf(user)) }}
                    >
                      {initial(displayOf(user))}
                    </div>
                    <span className="call-participant-name">Ты</span>
                  </div>
                </div>
                <div className="call-screen-status">
                  {micError ? '⚠️ Нет доступа к микрофону' : callStatus === 'outgoing' ? 'Звоним…' : 'В разговоре'}
                </div>
                <div className="call-screen-controls">
                  {!micError && callStatus === 'active' && (
                    <button
                      className={'call-ctrl' + (muted ? ' muted' : '')}
                      onClick={toggleMute}
                      title={muted ? 'Включить микрофон' : 'Выключить микрофон'}
                    >
                      {muted ? '🔇' : '🎤'}
                    </button>
                  )}
                  <button className="call-ctrl hangup" onClick={hangUp} title="Положить трубку">
                    📵
                  </button>
                </div>
              </div>
            ) : (
              <>
            <div className="messages">
              {dmMessages.length === 0 && <div className="empty">Начни переписку с {displayOf(activeDmUser)} 👋</div>}
              {dmMessages.map((m, i) => {
                const prev = dmMessages[i - 1]
                const sameDay =
                  prev && new Date(prev.createdAt).toDateString() === new Date(m.createdAt).toDateString()
                const showDate = !prev || !sameDay
                const grouped =
                  !!prev &&
                  prev.senderId === m.senderId &&
                  !!sameDay &&
                  new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60 * 1000
                return (
                  <Fragment key={m.id}>
                    {showDate && (
                      <div className="date-divider">
                        <span>{formatDate(m.createdAt)}</span>
                      </div>
                    )}
                    <div className={'message' + (grouped ? ' grouped' : '')}>
                      {grouped ? (
                        <div className="message-gutter">
                          <span className="hover-time">{formatTime(m.createdAt)}</span>
                        </div>
                      ) : (
                        <div className="avatar" style={{ background: avatarColor(displayOf(m.sender)) }}>
                          {initial(displayOf(m.sender))}
                        </div>
                      )}
                      <div className="message-body">
                        {!grouped && (
                          <div className="message-head">
                            <span className="author">{displayOf(m.sender)}</span>
                            <span className="time">{formatTime(m.createdAt)}</span>
                          </div>
                        )}
                        <div className="content">{m.content}</div>
                      </div>
                    </div>
                  </Fragment>
                )
              })}
              <div ref={dmBottomRef} />
            </div>
            {typingText('dm:' + activeDmUserId) && (
              <div className="typing-indicator">{typingText('dm:' + activeDmUserId)}</div>
            )}
            <form className="composer" onSubmit={sendDm}>
              {emojiOpen && (
                <div className="emoji-popup">
                  {EMOJIS.map((e) => (
                    <button type="button" key={e} className="emoji" onClick={() => setDmText((t) => t + e)}>
                      {e}
                    </button>
                  ))}
                </div>
              )}
              <div className="composer-field">
                <input
                  value={dmText}
                  onChange={(e) => {
                    setDmText(e.target.value)
                    notifyTyping('dm')
                  }}
                  placeholder={`Написать ${displayOf(activeDmUser)}`}
                  autoFocus
                />
                <button type="button" className="emoji-toggle" onClick={() => setEmojiOpen((o) => !o)} title="Эмодзи">
                  😀
                </button>
                <button type="submit" className="send-btn" disabled={!dmText.trim()} title="Отправить">
                  ➤
                </button>
              </div>
            </form>
              </>
            )}
          </>
        ) : (
          <div className="friends-panel">
            <header className="channel-header">
              <button className="menu-btn" onClick={() => setSidebarOpen(true)} title="Меню">
                ☰
              </button>
              <span className="friends-title">👋 Друзья</span>
            </header>
            <div className="friends-body">
              <form className="add-friend" onSubmit={addFriend}>
                <input
                  value={addFriendName}
                  onChange={(e) => setAddFriendName(e.target.value)}
                  placeholder="Добавить друга по логину"
                />
                <button type="submit" className="primary" disabled={!addFriendName.trim()}>
                  Добавить
                </button>
              </form>
              {addFriendMsg && <div className="add-friend-msg">{addFriendMsg}</div>}

              {incoming.length > 0 && (
                <div className="friends-section">
                  <div className="friends-section-title">Входящие заявки — {incoming.length}</div>
                  {incoming.map((r) => (
                    <div className="friend-row" key={r.id}>
                      <div className="avatar small" style={{ background: avatarColor(displayOf(r.user)) }}>
                        {initial(displayOf(r.user))}
                      </div>
                      <span className="friend-name">{displayOf(r.user)}</span>
                      <button className="primary small" onClick={() => acceptRequest(r.id)}>
                        Принять
                      </button>
                      <button className="link" onClick={() => declineRequest(r.id)}>
                        Отклонить
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {outgoing.length > 0 && (
                <div className="friends-section">
                  <div className="friends-section-title">Исходящие — {outgoing.length}</div>
                  {outgoing.map((r) => (
                    <div className="friend-row" key={r.id}>
                      <div className="avatar small" style={{ background: avatarColor(displayOf(r.user)) }}>
                        {initial(displayOf(r.user))}
                      </div>
                      <span className="friend-name">{displayOf(r.user)}</span>
                      <span className="friend-pending">ожидает</span>
                      <button className="link" onClick={() => declineRequest(r.id)}>
                        Отменить
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="friends-section">
                <div className="friends-section-title">Друзья — {friends.length}</div>
                {friends.length === 0 && <div className="dm-empty">Пока никого. Добавь друга по логину выше.</div>}
                {friends.map((f) => (
                  <div className="friend-row" key={f.id}>
                    <div className="avatar small" style={{ background: avatarColor(displayOf(f)) }}>
                      {initial(displayOf(f))}
                      {onlineIds.has(f.id) && <span className="online-dot" />}
                    </div>
                    <span className="friend-name">{displayOf(f)}</span>
                    <span className={'friend-status' + (onlineIds.has(f.id) ? ' online' : '')}>
                      {onlineIds.has(f.id) ? 'в сети' : formatLastSeen(f.lastSeenAt)}
                    </span>
                    <button className="primary small" onClick={() => openDm(f.id)}>
                      Написать
                    </button>
                    <button className="friend-call" onClick={() => startCall(f)} title="Позвонить">
                      📞
                    </button>
                    <button className="friend-remove" onClick={() => removeFriendFn(f.id)} title="Удалить из друзей">
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Колонка участников сервера: «в сети» / «не в сети» (только члены этого сервера) */}
      {view === 'server' && (
      <aside className="members">
        <div className="members-title">В сети — {onlineMembers.length}</div>
        {onlineMembers.map((u) => (
          <div className="member" key={u.id}>
            <div className="avatar small" style={{ background: avatarColor(displayOf(u)) }}>
              {initial(displayOf(u))}
              <span className="online-dot" />
            </div>
            <span className="member-name">
              {displayOf(u)}
              {u.id === user.id ? ' (ты)' : ''}
            </span>
          </div>
        ))}
        {offlineMembers.length > 0 && (
          <>
            <div className="members-title">Не в сети — {offlineMembers.length}</div>
            {offlineMembers.map((u) => (
              <div className="member offline" key={u.id} title={formatLastSeen(u.lastSeenAt)}>
                <div className="avatar small" style={{ background: avatarColor(displayOf(u)) }}>
                  {initial(displayOf(u))}
                </div>
                <span className="member-name">
                  {displayOf(u)}
                  {u.id === user.id ? ' (ты)' : ''}
                </span>
              </div>
            ))}
          </>
        )}
      </aside>
      )}

      {/* Модальные окна */}
      {modal && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            {modal === 'invite' ? (
              <>
                <h2>Код приглашения</h2>
                <p className="hint-text">Передай этот код — по нему можно вступить в «{activeServer?.name}».</p>
                {modalError ? (
                  <div className="error">{modalError}</div>
                ) : (
                  <div className="invite-code">
                    <code>{inviteCode || '…'}</code>
                    <button className="copy" onClick={copyInvite} disabled={!inviteCode}>
                      {copied ? 'Скопировано ✓' : 'Копировать'}
                    </button>
                  </div>
                )}
                <div className="modal-actions">
                  <button className="primary" onClick={closeModal}>
                    Готово
                  </button>
                </div>
              </>
            ) : modal === 'deleteServer' ? (
              <>
                <h2>Удалить сервер?</h2>
                <p className="hint-text">
                  Сервер «{activeServer?.name}» и все его каналы и сообщения будут удалены безвозвратно.
                </p>
                {modalError && <div className="error">{modalError}</div>}
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Отмена
                  </button>
                  <button type="button" className="primary danger" onClick={deleteServer}>
                    Удалить
                  </button>
                </div>
              </>
            ) : modal === 'renameServer' ? (
              <>
                <h2>Переименовать сервер</h2>
                <input
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder="Название сервера"
                />
                {modalError && <div className="error">{modalError}</div>}
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Отмена
                  </button>
                  <button type="button" className="primary" onClick={renameServer}>
                    Сохранить
                  </button>
                </div>
              </>
            ) : modal === 'channelSettings' ? (
              <>
                <h2>Настройки канала</h2>
                <input
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder="название-канала"
                />
                {modalError && <div className="error">{modalError}</div>}
                <div className="settings-actions">
                  <button type="button" className="primary" onClick={renameChannel}>
                    Сохранить имя
                  </button>
                  {settingsChannel?.type === 'text' && (
                    <button type="button" className="btn-warn" onClick={clearChannel}>
                      🧹 Очистить чат
                    </button>
                  )}
                  <button type="button" className="btn-danger" onClick={deleteChannel}>
                    🗑 Удалить канал
                  </button>
                </div>
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Закрыть
                  </button>
                </div>
              </>
            ) : modal === 'adminUsers' ? (
              <>
                <h2>Пользователи</h2>
                <p className="hint-text">
                  Всего: {adminUsers.length}. Удаление аккаунта необратимо — вместе с его серверами и сообщениями.
                </p>
                {modalError && <div className="error">{modalError}</div>}
                <div className="admin-user-list">
                  {adminUsers.map((u) => (
                    <div className="admin-user-row" key={u.id}>
                      <div className="avatar small" style={{ background: avatarColor(u.username) }}>
                        {initial(u.username)}
                      </div>
                      <div className="au-meta">
                        <span className="au-name">
                          {u.username}
                          {u.id === user.id ? ' (ты)' : ''}
                        </span>
                        <span className="au-stats">
                          {u._count.messages} сообщ. · {u._count.ownedServers} серв.
                        </span>
                      </div>
                      {u.id !== user.id && (
                        <button
                          type="button"
                          className="btn-danger small"
                          onClick={() => deleteUser(u.id, u.username)}
                          title="Удалить пользователя"
                        >
                          🗑
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Закрыть
                  </button>
                </div>
              </>
            ) : modal === 'settings' ? (
              <>
                <h2>Настройки</h2>

                <label className="settings-label">Ник для отображения</label>
                <div className="settings-row">
                  <input
                    className="settings-input"
                    value={nickInput}
                    onChange={(e) => setNickInput(e.target.value)}
                    placeholder={user.username}
                    maxLength={32}
                  />
                  <button type="button" className="primary small" onClick={saveDisplayName}>
                    Сохранить
                  </button>
                </div>
                <div className="settings-hint">Логин для входа: {user.username}</div>

                <label className="settings-label">Микрофон</label>
                <select className="settings-select" value={micId} onChange={(e) => pickMic(e.target.value)}>
                  <option value="">По умолчанию</option>
                  {audioInputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || 'Микрофон ' + d.deviceId.slice(0, 6)}
                    </option>
                  ))}
                </select>

                <label className="settings-label">Динамик</label>
                <select className="settings-select" value={spkId} onChange={(e) => pickSpk(e.target.value)}>
                  <option value="">По умолчанию</option>
                  {audioOutputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || 'Динамик ' + d.deviceId.slice(0, 6)}
                    </option>
                  ))}
                </select>

                {settingsMsg && <div className="add-friend-msg">{settingsMsg}</div>}

                <div className="settings-actions">
                  <button type="button" className="primary" onClick={() => openModal('changePassword')}>
                    🔑 Сменить пароль
                  </button>
                  {isAdmin && (
                    <button type="button" className="primary" onClick={() => openModal('adminUsers')}>
                      👥 Пользователи
                    </button>
                  )}
                  <button type="button" className="btn-danger" onClick={onLogout}>
                    ⎋ Выйти из аккаунта
                  </button>
                </div>
                <div className="modal-actions">
                  <button type="button" className="link" onClick={closeModal}>
                    Закрыть
                  </button>
                </div>
              </>
            ) : modal === 'changePassword' ? (
              <>
                <h2>Сменить пароль</h2>
                {pwOk ? (
                  <>
                    <p className="hint-text">Пароль изменён ✓</p>
                    <div className="modal-actions">
                      <button type="button" className="primary" onClick={closeModal}>
                        Готово
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <input
                      type="password"
                      autoFocus
                      value={pwCurrent}
                      onChange={(e) => setPwCurrent(e.target.value)}
                      placeholder="Текущий пароль"
                    />
                    <input
                      type="password"
                      value={pwNew}
                      onChange={(e) => setPwNew(e.target.value)}
                      placeholder="Новый пароль (минимум 6 символов)"
                    />
                    {modalError && <div className="error">{modalError}</div>}
                    <div className="modal-actions">
                      <button type="button" className="link" onClick={closeModal}>
                        Отмена
                      </button>
                      <button
                        type="button"
                        className="primary"
                        onClick={changePassword}
                        disabled={!pwCurrent || !pwNew}
                      >
                        Сменить
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <form onSubmit={submitModal}>
                <h2>{modalTitle}</h2>
                <input
                  autoFocus
                  value={modalValue}
                  onChange={(e) => setModalValue(e.target.value)}
                  placeholder={
                    modal === 'server'
                      ? 'Название сервера'
                      : modal === 'channel'
                        ? 'название-канала'
                        : 'вставь код приглашения'
                  }
                />
                {modal === 'channel' && (
                  <div className="type-toggle">
                    <button
                      type="button"
                      className={'type-opt' + (channelType === 'text' ? ' active' : '')}
                      onClick={() => setChannelType('text')}
                    >
                      # Текстовый
                    </button>
                    <button
                      type="button"
                      className={'type-opt' + (channelType === 'voice' ? ' active' : '')}
                      onClick={() => setChannelType('voice')}
                    >
                      🔊 Голосовой
                    </button>
                  </div>
                )}
                {modalError && <div className="error">{modalError}</div>}
                <div className="modal-actions">
                  {modal === 'server' && (
                    <button type="button" className="link left" onClick={() => openModal('join')}>
                      Войти по коду
                    </button>
                  )}
                  <button type="button" className="link" onClick={closeModal}>
                    Отмена
                  </button>
                  <button type="submit" className="primary">
                    {modal === 'join' ? 'Войти' : 'Создать'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Входящий звонок */}
      {incomingCall && (
        <div className="modal-overlay">
          <div className="modal call-incoming">
            <div className="avatar call-avatar" style={{ background: avatarColor(displayOf(incomingCall.from)) }}>
              {initial(displayOf(incomingCall.from))}
            </div>
            <h2>{displayOf(incomingCall.from)}</h2>
            <p className="hint-text">Входящий звонок…</p>
            <div className="call-actions">
              <button className="call-accept" onClick={acceptCall}>
                📞 Принять
              </button>
              <button className="call-decline" onClick={declineCall}>
                📵 Отклонить
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Короткая заметка о звонке («отклонён» / «не в сети») */}
      {callNote && <div className="call-note">{callNote}</div>}

      {/* Сюда LiveKit добавляет невидимые аудио-элементы собеседников */}
      <div ref={audioContainerRef} style={{ display: 'none' }} />
    </div>
  )
}

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import Modal from '../components/ui/Modal'
import MediaPicker, { mediaPickerRecentlyUsed, type MediaTab } from '../components/MediaPicker'
import { pinChatToBottomDuringLayout } from '../lib/platform/keyboardScroll'
import EmojiImg from '../components/EmojiImg'
import ChatMediaGallery, { hasChatMedia, type ChatMediaItem } from '../components/ChatMediaGallery'
import ComposerBanner from '../components/chat/ComposerBanner'
import ChatFileDropZone from '../components/chat/ChatFileDropZone'
import MessageReactions from '../components/chat/MessageReactions'
import MessageText from '../components/chat/MessageText'
import MobileInfoSheet from '../components/chat/MobileInfoSheet'
import ReplyQuote from '../components/chat/ReplyQuote'
import { Icon } from '../components/ui/Icon'
import { copyText, cx } from '../lib/ui'
import { api, fileUrl } from '../lib/net/api'
import { decryptList, getStatus, encryptFile, safetyCode } from '../lib/crypto/e2ee'
import E2eeVerifyModal, { readSeenCode, readVerifiedCode, rememberSeenCode } from '../components/E2eeVerifyModal'
import { downscaleImage } from '../lib/image'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_MB } from '../lib/uploadLimits'
import { formatDayLabel, formatSize, formatTime, isGifOnly, isStickerOnly, isEmojiOnly, renderContent } from '../lib/format'
import { findInviteInText } from '../lib/inviteLink'
import { isVisualAttachment } from '../lib/messagePreview'
import InviteCard from '../components/chat/InviteCard'
import {
  applyMessageUpdate,
  applyReactionUpdate,
  mergeDelivered,
  newDmClientId,
  replyPreviewText,
  withDeliveryFromRead,
  type ReplySource,
} from '../lib/dmMessages'
import { highlight } from '../lib/highlight'
import DmAttachmentView from '../components/DmAttachmentView'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Attachment, type DMMessage, type DMReactionSummary, type PersonUser, useLastSeenLabel } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../hooks/useIsMobile'
import { QUICK_REACTIONS } from '../lib/reactions'
import MessagesSidebar from './MessagesSidebar'
import './messages.css'

const MAX_PENDING_ATTACHMENTS = 10

interface PendingDmAttachment {
  attachment: Attachment
  fileKey: string | null
  previewUrl: string | null
}

export default function DmPage() {
  const { userId = '' } = useParams()
  const { token, user } = useAppCtx()
  const meId = user.id
  const data = useAppData()
  const lastSeenLabel = useLastSeenLabel()
  const { socket, friends, conversations, online, nameOf, nicknames, sendDm, editDm, deleteDm, markDmRead, setActiveDm, notifyDmTyping, setFriendNickname, favorites, toggleFavorite, removeFriend, deleteDmConversation, statusOf } =
    data
  const voice = useVoiceCtx()
  const nav = useNavigate()
  const isMobile = useIsMobile()
  // Полноэкранный звонок закрывает собой переписку целиком. Страница при этом остаётся
  // смонтированной, и без этой проверки приложение считало диалог ОТКРЫТЫМ: сообщение
  // собеседника не давало ни плашки, ни счётчика, ни звука — и вдобавок сразу уезжало
  // серверу как «прочитанное», хотя человек его не видел. Виден диалог или нет — решает
  // не маршрут, а то, что нарисовано поверх.
  const coveredByCall = Boolean(voice.callPeer && voice.callExpanded)
  const coveredByCallRef = useRef(coveredByCall)
  coveredByCallRef.current = coveredByCall

  const [messages, setMessages] = useState<DMMessage[]>([])
  const [replyTo, setReplyTo] = useState<DMMessage | null>(null)
  // Контекстное меню сообщения (действия по клику/правой кнопке/тапу) — позиция у курсора
  const [menuFor, setMenuFor] = useState<{ msg: DMMessage; x: number; y: number } | null>(null)
  const [copyAction, setCopyAction] = useState<{ messageId: string; text: string; label: string; copied: boolean } | null>(null)
  const [editingMessage, setEditingMessage] = useState<DMMessage | null>(null)
  const [editingBusy, setEditingBusy] = useState(false)
  const [editError, setEditError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [peerTyping, setPeerTyping] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<PendingDmAttachment[]>([])
  const pendingFilesRef = useRef<PendingDmAttachment[]>([])
  pendingFilesRef.current = pendingFiles
  useEffect(() => {
    return () => pendingFilesRef.current.forEach((item) => item.previewUrl && URL.revokeObjectURL(item.previewUrl))
  }, [])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  // Открытая вкладка поповера композера (эмодзи/гифки/стикеры); null — закрыт
  const [pickerTab, setPickerTab] = useState<MediaTab | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchScanned, setSearchScanned] = useState(0)
  const [searchError, setSearchError] = useState('')
  const [searchRetryKey, setSearchRetryKey] = useState(0)
  const [moreOpen, setMoreOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const [commonServers, setCommonServers] = useState<{ id: string; name: string }[]>([])
  const [pinnedMsgs, setPinnedMsgs] = useState<DMMessage[]>([])
  const bottomRef = useRef<HTMLDivElement>(null)
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Кнопка «вниз»: показываем, когда лента прокручена вверх; считаем пришедшие за это время
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const [newCount, setNewCount] = useState(0)
  const msgsRef = useRef<HTMLDivElement>(null)
  const prevLenRef = useRef(0)
  const justOpenedRef = useRef(true)
  const loadingOlderRef = useRef(false)
  const restoreScrollHeightRef = useRef<number | null>(null)
  const skipAutoScrollRef = useRef(false)
  const activeUserIdRef = useRef(userId)
  const pendingScrollIdRef = useRef<string | null>(null)
  const draftBeforeEditRef = useRef('')
  const messageMenuTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const searchLoadingRef = useRef(false)
  const searchRunRef = useRef(0)
  const searchMessageCountRef = useRef(0)
  // Был ли разрыв сокета: ставим на disconnect, чтобы догрузить пропущенное только после
  // реального реконнекта, а не на первом (историю тогда грузит отдельный эффект).
  const reconnectRef = useRef(false)
  activeUserIdRef.current = userId

  // Голосовые сообщения (MediaRecorder → загрузка как audio-вложение)
  const [recording, setRecording] = useState(false)
  const [recordSeconds, setRecordSeconds] = useState(0)
  const [voiceSending, setVoiceSending] = useState(false)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recChunksRef = useRef<Blob[]>([])
  const recStreamRef = useRef<MediaStream | null>(null)
  const recTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const recCancelRef = useRef(false)

  // Собеседник: из друзей (там есть lastSeenAt) → из диалогов → из сообщений → заглушка.
  const peer: PersonUser =
    friends.find((f) => f.id === userId) ||
    conversations.find((c) => c.user.id === userId)?.user ||
    messages.find((m) => m.senderId === userId)?.sender || { id: userId, username: 'Пользователь' }

  const isOnline = online.has(userId)
  const isFriend = friends.some((f) => f.id === userId)

  // Статус сквозного шифрования с этим собеседником — для индикатора и решения «шифровать ли файл».
  const [e2eStatus, setE2eStatus] = useState<'active' | 'peer-not-ready' | 'unavailable'>('peer-not-ready')
  useEffect(() => {
    let cancelled = false
    void getStatus(userId)
      .then((s) => !cancelled && setE2eStatus(s))
      .catch(() => {
        if (!cancelled) setE2eStatus('unavailable')
      })
    return () => {
      cancelled = true
    }
  }, [userId, messages.length])

  // Сверен ли отпечаток с этим собеседником: отметка хранится вместе с самим кодом,
  // поэтому смена ключа (новое устройство или подмена) сама сбрасывает «сверено».
  // Параллельно запоминаем последний увиденный код — даже без сверки: только так можно
  // заметить, что ключ собеседника подменили посреди переписки.
  const [verifyOpen, setVerifyOpen] = useState(false)
  const [e2eVerified, setE2eVerified] = useState(false)
  const [codeChanged, setCodeChanged] = useState(false)
  const [currentCode, setCurrentCode] = useState<string | null>(null)
  useEffect(() => {
    setCodeChanged(false)
    setCurrentCode(null)
    if (e2eStatus !== 'active') {
      setE2eVerified(false)
      return
    }
    let cancelled = false
    void safetyCode(userId)
      .then((code) => {
        if (cancelled || !code) return
        setCurrentCode(code)
        setE2eVerified(readVerifiedCode(user.id, userId) === code)
        const seen = readSeenCode(user.id, userId)
        if (!seen) rememberSeenCode(user.id, userId, code)
        else if (seen !== code) setCodeChanged(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [userId, user.id, e2eStatus])

  // «Скрыть» на плашке = принять новый ключ как текущий: второй раз о нём не напомним.
  function acceptChangedCode() {
    if (currentCode) rememberSeenCode(user.id, userId, currentCode)
    setCodeChanged(false)
  }

  // Открытый диалог отмечаем отдельно от загрузки истории: пока звонок раскрыт поверх
  // страницы, диалог не открыт, а когда звонок свернули — открыт снова, и перечитывать
  // ради этого всю переписку незачем.
  useEffect(() => {
    if (!userId || coveredByCall) return
    setActiveDm(userId)
    markDmRead(userId)
    return () => setActiveDm(null)
  }, [userId, coveredByCall, setActiveDm, markDmRead])

  // Загрузка истории
  useEffect(() => {
    if (!userId) return
    setMessages([])
    setReplyTo(null)
    setEditingMessage(null)
    setEditingBusy(false)
    setEditError('')
    setSearchOpen(false)
    setSearchQuery('')
    setSearchLoading(false)
    setSearchScanned(0)
    setSearchError('')
    setSearchRetryKey(0)
    searchLoadingRef.current = false
    setHistoryLoading(true)
    setLoadingOlder(false)
    setHistoryError('')
    setHasMore(false)
    setNextCursor(null)
    let cancelled = false
    api
      .getDmMessages(userId, token)
      .then(async (d) => {
        const decrypted = await decryptList<DMMessage>(userId, d.messages) // снимаем E2E-шифрование истории
        const msgs = withDeliveryFromRead(decrypted, meId, d.peerReadAt ?? null)
        if (!cancelled) {
          setMessages(msgs)
          setHasMore(!!d.hasMore)
          setNextCursor(d.nextCursor || null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMessages([])
          setHistoryError('Не удалось загрузить переписку')
        }
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [userId, token, meId])

  // Общие сообщества + закреплённые сообщения (для инфо-панели)
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    api
      .getCommonServers(userId, token)
      .then((d) => {
        if (!cancelled) setCommonServers(d.servers || [])
      })
      .catch(() => {
        if (!cancelled) setCommonServers([])
      })
    api
      .getPinnedDms(userId, token)
      .then(async (d) => {
        const msgs = await decryptList<DMMessage>(userId, d.messages || [])
        if (!cancelled) setPinnedMsgs(msgs)
      })
      .catch(() => {
        if (!cancelled) setPinnedMsgs([])
      })
    return () => {
      cancelled = true
    }
  }, [userId, token])

  // Приём сообщений и индикатора «печатает» для ОТКРЫТОГО собеседника
  useEffect(() => {
    if (!socket) return
    async function onMsg(m: DMMessage) {
      const other = m.senderId === meId ? m.recipientId : m.senderId
      if (other !== userId) return
      const [openMessage] = await decryptList<DMMessage>(userId, [m])
      setMessages((prev) => mergeDelivered(prev, { ...openMessage, delivery: 'sent' }))
      // «Прочитано» — только если переписку действительно видно: за развёрнутым звонком
      // страница закрыта, и отправитель получал бы две галочки за непрочитанное.
      if (m.senderId !== meId && !coveredByCallRef.current) markDmRead(userId)
    }
    async function onUpdated(m: DMMessage) {
      const other = m.senderId === meId ? m.recipientId : m.senderId
      if (other !== userId) return
      const [openMessage] = await decryptList<DMMessage>(userId, [m])
      setMessages((prev) => applyMessageUpdate(prev, openMessage))
      setPinnedMsgs((prev) =>
        openMessage.deletedAt
          ? prev.filter((item) => item.id !== openMessage.id)
          : applyMessageUpdate(prev, openMessage)
      )
      setReplyTo((current) => (current?.id === openMessage.id ? (openMessage.deletedAt ? null : openMessage) : current))
      setEditingMessage((current) =>
        current?.id === openMessage.id ? (openMessage.deletedAt ? null : openMessage) : current
      )
    }
    function onTyping(p: { fromUserId: string }) {
      if (p.fromUserId !== userId) return
      setPeerTyping(true)
      clearTimeout(typingTimer.current)
      typingTimer.current = setTimeout(() => setPeerTyping(false), 4000)
    }
    // Собеседник прочитал переписку — ставим «прочитано» (две галочки) своим сообщениям
    // вплоть до момента прочтения. Не трогаем «отправляется»/«ошибка».
    function onRead(p: { byUserId: string; at: string }) {
      if (p.byUserId !== userId) return
      const atMs = new Date(p.at).getTime()
      setMessages((prev) =>
        prev.map((m) =>
          m.senderId === meId &&
          (m.delivery === 'sent' || m.delivery === 'read') &&
          new Date(m.createdAt).getTime() <= atMs
            ? { ...m, delivery: 'read' }
            : m
        )
      )
    }
    function onReactions(p: { messageId: string; reactions: DMReactionSummary[] }) {
      if (!p?.messageId || !Array.isArray(p.reactions)) return
      setMessages((prev) => applyReactionUpdate(prev, p.messageId, p.reactions))
      setPinnedMsgs((prev) => applyReactionUpdate(prev, p.messageId, p.reactions))
      setMenuFor((current) =>
        current?.msg.id === p.messageId
          ? { ...current, msg: { ...current.msg, reactions: p.reactions } }
          : current
      )
    }
    // Догрузка пропущенного после реконнекта: socket.io НЕ буферизует события за время
    // разрыва, поэтому сообщения (и правки), пришедшие пока сокета не было, в live-ленту не
    // попадают. Перечитываем последнюю страницу и вливаем недостающее/изменённое по id.
    async function catchUp() {
      try {
        const d = await api.getDmMessages(userId, token)
        const fresh = withDeliveryFromRead(await decryptList<DMMessage>(userId, d.messages), meId, d.peerReadAt ?? null)
        if (activeUserIdRef.current !== userId) return
        setMessages((prev) => {
          const prevIds = new Set(prev.map((x) => x.id))
          const freshById = new Map(fresh.map((x) => [x.id, x]))
          let changed = false
          const merged = prev.map((x) => {
            const f = freshById.get(x.id)
            if (!f) return x
            if (f.content !== x.content || f.editedAt !== x.editedAt || f.deletedAt !== x.deletedAt) changed = true
            return { ...f, reactions: f.reactions ?? x.reactions }
          })
          for (const f of fresh) {
            if (!prevIds.has(f.id)) {
              merged.push(f)
              changed = true
            }
          }
          if (!changed) return prev
          merged.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
          return merged
        })
        markDmRead(userId)
      } catch {
        /* игнор — следующий реконнект/переход попробует снова */
      }
    }
    function onConnect() {
      if (!reconnectRef.current) return
      reconnectRef.current = false
      void catchUp()
    }
    function onDisconnect() {
      reconnectRef.current = true
    }
    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('dm_message', onMsg)
    socket.on('dm_message_updated', onUpdated)
    socket.on('dm_reactions_updated', onReactions)
    socket.on('dm_typing', onTyping)
    socket.on('dm_read', onRead)
    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('dm_message', onMsg)
      socket.off('dm_message_updated', onUpdated)
      socket.off('dm_reactions_updated', onReactions)
      socket.off('dm_typing', onTyping)
      socket.off('dm_read', onRead)
    }
  }, [socket, userId, token, meId, markDmRead])

  // Сброс состояния прокрутки при переходе в другой диалог
  useEffect(() => {
    justOpenedRef.current = true
    prevLenRef.current = 0
    loadingOlderRef.current = false
    restoreScrollHeightRef.current = null
    skipAutoScrollRef.current = false
    pendingScrollIdRef.current = null
    setShowScrollBtn(false)
    setNewCount(0)
  }, [userId])

  const loadOlderMessages = useCallback(async () => {
    if (historyLoading || loadingOlderRef.current || searchLoadingRef.current || !hasMore || !nextCursor) return
    loadingOlderRef.current = true
    setLoadingOlder(true)
    setHistoryError('')
    const requestedUserId = userId
    try {
      const d = await api.getDmMessages(requestedUserId, token, nextCursor)
      const decrypted = await decryptList<DMMessage>(requestedUserId, d.messages || [])
      if (activeUserIdRef.current !== requestedUserId) return
      const older = withDeliveryFromRead(decrypted, meId, d.peerReadAt ?? null)
      if (older.length > 0) {
        restoreScrollHeightRef.current = msgsRef.current?.scrollHeight ?? null
        skipAutoScrollRef.current = true
        setMessages((prev) => {
          const known = new Set(prev.map((m) => m.id))
          return [...older.filter((m) => !known.has(m.id)), ...prev]
        })
      }
      setHasMore(!!d.hasMore)
      setNextCursor(d.nextCursor || null)
    } catch {
      if (activeUserIdRef.current === requestedUserId) setHistoryError('Не удалось загрузить более ранние сообщения')
    } finally {
      if (activeUserIdRef.current === requestedUserId) {
        loadingOlderRef.current = false
        setLoadingOlder(false)
      }
    }
  }, [hasMore, historyLoading, meId, nextCursor, token, userId])

  // После добавления старой страницы компенсируем выросшую высоту ленты:
  // пользователь остаётся ровно на том сообщении, которое читал.
  useLayoutEffect(() => {
    const el = msgsRef.current
    const oldHeight = restoreScrollHeightRef.current
    if (!el || oldHeight === null) return
    el.scrollTop += el.scrollHeight - oldHeight
    restoreScrollHeightRef.current = null
  }, [messages])

  // На мобильном пикер встраивается под композером и отнимает высоту у ленты.
  // Доматываем после его фактического появления; ResizeObserver в helper поймает
  // и последующее расширение viewport после закрытия экранной клавиатуры.
  useLayoutEffect(() => {
    if (isMobile && pickerTab) pinChatToBottomDuringLayout(msgsRef.current)
  }, [isMobile, pickerTab])

  // На высоком экране первая страница может не создать полосу прокрутки.
  // В таком случае автоматически добираем страницы, пока лента не заполнится.
  useEffect(() => {
    const el = msgsRef.current
    if (!historyLoading && !loadingOlder && hasMore && el && el.scrollHeight <= el.clientHeight + 40) {
      void loadOlderMessages()
    }
  }, [historyLoading, loadingOlder, hasMore, messages.length, loadOlderMessages])

  // Умная автопрокрутка: при первом показе диалога и для своих сообщений — всегда вниз;
  // при чужом сообщении прокручиваем, только если пользователь уже у низа (иначе не
  // вырываем его из чтения истории — вместо этого копим счётчик на кнопке «вниз»).
  useEffect(() => {
    const el = msgsRef.current
    const grew = messages.length > prevLenRef.current
    const lastOwn = messages.length > 0 && messages[messages.length - 1].senderId === meId
    prevLenRef.current = messages.length
    if (!el) return
    if (skipAutoScrollRef.current) {
      skipAutoScrollRef.current = false
      return
    }
    if (justOpenedRef.current && messages.length > 0) {
      // Держим низ закреплённым, пока дорисовываются превью ссылок и медиа.
      // Жест прокрутки сразу отменяет закрепление, поэтому историю можно читать
      // без ожидания окончания этого короткого окна.
      pinChatToBottomDuringLayout(el, 5000)
      justOpenedRef.current = false
      setNewCount(0)
      setShowScrollBtn(false)
      return
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
    if (nearBottom || lastOwn) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
      setNewCount(0)
    } else if (grew) {
      setNewCount((c) => c + 1)
    }
  }, [messages, peerTyping, meId, isMobile])

  // Слежение за прокруткой ленты — показать/скрыть кнопку «вниз»
  function onMsgsScroll() {
    const el = msgsRef.current
    if (!el) return
    if (el.scrollTop < 120) void loadOlderMessages()
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
    setShowScrollBtn(!nearBottom)
    if (nearBottom) setNewCount(0)
  }
  function scrollToBottom() {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    setNewCount(0)
    setShowScrollBtn(false)
  }

  // Авто-рост поля ввода под текст (до ~6 строк, дальше — внутренний скролл).
  // Растим только под реальный текст: пустое поле = 1 строка, иначе перенос
  // плейсхолдера на узком мобильном поле раздул бы его до 2 строк.
  // multiline — стало больше одной строки: переключаем радиус с «пилюли» на обычный
  // (иначе при росте высоты пилюля даёт огромные полукруглые торцы — некрасиво).
  const [multiline, setMultiline] = useState(false)
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    const sh = ta.scrollHeight
    if (text) ta.style.height = Math.min(sh, 140) + 'px'
    setMultiline(!!text && sh > 34)
  }, [text])

  async function enqueueDm(
    content: string,
    attachment?: Attachment,
    existingClientId?: string,
    reply?: ReplySource | null,
    attachmentKey?: string
  ): Promise<void> {
    const openText = content.trim()
    if (!openText && !attachment) return
    const clientId = existingClientId || newDmClientId()
    const optimistic: DMMessage = {
      id: `pending:${clientId}`,
      clientId,
      replyToId: reply?.id ?? null,
      replyTo: reply
        ? {
            id: reply.id,
            content: reply.content,
            senderId: reply.senderId,
            attachmentUrl: reply.attachmentUrl ?? null,
            attachmentName: reply.attachmentName ?? null,
            attachmentType: reply.attachmentType ?? null,
            sender: reply.sender,
          }
        : null,
      content: openText,
      createdAt: new Date().toISOString(),
      senderId: meId,
      recipientId: userId,
      attachmentUrl: attachment?.url ?? null,
      attachmentName: attachment?.name ?? null,
      attachmentType: attachment?.type ?? null,
      attachmentSize: attachment?.size ?? null,
      fileKey: attachmentKey ?? null,
      delivery: 'sending',
      sender: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
      recipient: peer,
    }
    setMessages((prev) => {
      const exists = prev.some((m) => m.clientId === clientId)
      return exists
        ? prev.map((m) => (m.clientId === clientId ? { ...m, delivery: 'sending' as const } : m))
        : [...prev, optimistic]
    })
    try {
      const delivered = await sendDm(peer, openText, attachment, attachmentKey, clientId, reply?.id)
      if (activeUserIdRef.current === userId) setMessages((prev) => mergeDelivered(prev, delivered))
    } catch {
      if (activeUserIdRef.current === userId) {
        setMessages((prev) =>
          prev.map((m) => (m.clientId === clientId ? { ...m, delivery: 'error' as const } : m))
        )
      }
    }
  }

  function retryMessage(m: DMMessage) {
    const attachment =
      m.attachmentUrl && m.attachmentName && m.attachmentType && m.attachmentSize
        ? { url: m.attachmentUrl, name: m.attachmentName, type: m.attachmentType, size: m.attachmentSize }
        : undefined
    void enqueueDm(m.content, attachment, m.clientId || undefined, m.replyTo, m.fileKey ?? undefined)
  }

  // Один клик открывает меню с небольшой задержкой: так двойной клик успевает отменить меню
  // и сразу включает ответ на сообщение. Правая кнопка открывает меню без задержки.
  function showCopyAction(e: MouseEvent<HTMLElement>, m: DMMessage) {
    if (!m.content || m.deletedAt) return
    const target = e.target as HTMLElement
    if (target.closest('button, input, textarea, audio, video')) return
    const link = target.closest<HTMLAnchorElement>('a[href]')
    const selection = window.getSelection()?.toString().trim() || ''
    if (selection) {
      setCopyAction(null)
      return
    }
    if (!link) return
    clearTimeout(messageMenuTimerRef.current)
    setMenuFor(null)
    setCopyAction({
      messageId: m.id,
      text: link.href,
      label: 'Копировать ссылку',
      copied: false,
    })
  }

  async function runCopyAction() {
    if (!copyAction) return
    const copied = await copyText(copyAction.text)
    setCopyAction((current) => current ? { ...current, copied } : current)
  }

  function canOpenMessageMenu(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    if (m.delivery === 'sending' || m.delivery === 'error' || m.deletedAt) return false
    // «Хвост» тапа по пикеру гифок (мобилка): после его закрытия клик долетает
    // до сообщения под пальцем — меню от такого клика не открываем
    if (mediaPickerRecentlyUsed()) return false
    if ((e.target as HTMLElement).closest('a, img, audio, button')) return false
    return (window.getSelection()?.toString() ?? '').length === 0
  }

  function showMessageMenu(m: DMMessage, clientX: number, clientY: number) {
    const MW = 238
    const MH = 288
    const x = Math.max(8, Math.min(clientX, window.innerWidth - MW))
    const y = Math.max(8, Math.min(clientY, window.innerHeight - MH))
    setCopyAction(null)
    setMenuFor({ msg: m, x, y })
  }

  function scheduleMessageMenu(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    clearTimeout(messageMenuTimerRef.current)
    if (e.detail > 1 || !canOpenMessageMenu(e, m)) return
    const { clientX, clientY } = e
    messageMenuTimerRef.current = setTimeout(() => showMessageMenu(m, clientX, clientY), 220)
  }

  function openMessageMenu(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    clearTimeout(messageMenuTimerRef.current)
    if (!canOpenMessageMenu(e, m)) return
    e.preventDefault()
    showMessageMenu(m, e.clientX, e.clientY)
  }

  function openMessageMenuFromButton(e: MouseEvent<HTMLButtonElement>, m: DMMessage) {
    clearTimeout(messageMenuTimerRef.current)
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    showMessageMenu(m, rect.left, rect.bottom + 4)
  }

  function replyOnDoubleClick(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    clearTimeout(messageMenuTimerRef.current)
    if (!canOpenMessageMenu(e, m)) return
    e.preventDefault()
    setMenuFor(null)
    beginReply(m)
  }

  useEffect(() => () => clearTimeout(messageMenuTimerRef.current), [])
  // Закрытие меню по Esc
  useEffect(() => {
    if (!menuFor) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuFor(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuFor])

  function beginReply(m: DMMessage) {
    if (m.delivery === 'sending' || m.delivery === 'error' || m.deletedAt) return
    if (editingMessage) cancelEditing()
    setReplyTo(m)
    setPickerTab(null)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function finishEditing() {
    setEditingMessage(null)
    setEditingBusy(false)
    setEditError('')
    setText(draftBeforeEditRef.current)
    draftBeforeEditRef.current = ''
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function cancelEditing() {
    finishEditing()
  }

  function beginEdit(m: DMMessage) {
    if (m.senderId !== meId || m.deletedAt || !m.content || recording || voiceSending) return
    draftBeforeEditRef.current = text
    setEditingMessage(m)
    setReplyTo(null)
    setEditError('')
    setText(m.content)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  async function saveEditedMessage() {
    if (!editingMessage || editingBusy) return
    const nextText = text.trim()
    if (!nextText || nextText === editingMessage.content.trim()) return
    setEditingBusy(true)
    setEditError('')
    try {
      const updated = await editDm(peer, editingMessage.id, nextText)
      setMessages((prev) => applyMessageUpdate(prev, updated))
      setPinnedMsgs((prev) => applyMessageUpdate(prev, updated))
      finishEditing()
    } catch (error) {
      setEditingBusy(false)
      setEditError(error instanceof Error ? error.message : 'Не удалось изменить сообщение')
    }
  }

  async function removeDmMessage(m: DMMessage) {
    if (m.senderId !== meId || m.deletedAt) return
    if (!window.confirm('Удалить это сообщение для всех?')) return
    try {
      const updated = await deleteDm(peer, m.id)
      setMessages((prev) => applyMessageUpdate(prev, updated))
      setPinnedMsgs((prev) => prev.filter((item) => item.id !== m.id))
      if (editingMessage?.id === m.id) finishEditing()
      if (replyTo?.id === m.id) setReplyTo(null)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось удалить сообщение')
    }
  }

  async function toggleDmReaction(m: DMMessage, emoji: string) {
    setMenuFor(null)
    if (!socket?.connected) {
      window.alert('Нет соединения с сервером')
      return
    }
    try {
      const result = await new Promise<{ messageId: string; reactions: DMReactionSummary[] }>((resolve, reject) => {
        socket.timeout(10_000).emit(
          'dm_reaction_toggle',
          { messageId: m.id, emoji },
          (
            timeoutError: Error | null,
            response?: { ok: boolean; error?: string; messageId?: string; reactions?: DMReactionSummary[] }
          ) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил реакцию'))
            if (!response?.ok || !response.messageId || !response.reactions)
              return reject(new Error(response?.error || 'Не удалось изменить реакцию'))
            resolve({ messageId: response.messageId, reactions: response.reactions })
          }
        )
      })
      setMessages((prev) => applyReactionUpdate(prev, result.messageId, result.reactions))
      setPinnedMsgs((prev) => applyReactionUpdate(prev, result.messageId, result.reactions))
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось изменить реакцию')
    }
  }

  function submit() {
    if (editingMessage) {
      void saveEditedMessage()
      return
    }
    if (!text.trim() && pendingFiles.length === 0) return
    if (pendingFiles.length > 0) {
      pendingFiles.forEach((item, index) => {
        void enqueueDm(
          index === 0 ? text : '',
          item.attachment,
          undefined,
          index === 0 ? replyTo : null,
          item.fileKey ?? undefined
        )
      })
    } else {
      void enqueueDm(text, undefined, undefined, replyTo)
    }
    setText('')
    setReplyTo(null)
    clearPendingFiles()
    setUploadError('')
    setPickerTab(null)
  }
  function send(e: FormEvent) {
    e.preventDefault()
    void submit()
  }
  // Выбор гифки/стикера отправляет его сразу отдельным сообщением (как в Discord):
  // в тексте уезжает только URL, получатели рендерят его инлайн-анимацией.
  function sendGif(url: string) {
    if (editingMessage) return
    setPickerTab(null)
    void enqueueDm(url, undefined, undefined, replyTo)
    setReplyTo(null)
  }
  async function removeFriendAndLeave() {
    setMoreOpen(false)
    if (!window.confirm(`Удалить ${nameOf(peer)} из друзей? Переписка тоже будет удалена у обоих.`)) return
    await removeFriend(userId)
    void nav('/messages')
  }
  async function clearConversation() {
    setMoreOpen(false)
    if (!window.confirm(`Удалить всю переписку с ${nameOf(peer)}? История исчезнет у обоих.`)) return
    try {
      await deleteDmConversation(userId)
      void nav('/messages')
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Не удалось удалить переписку')
    }
  }
  async function reportUser() {
    setMoreOpen(false)
    const reason = window.prompt(`Пожаловаться на ${nameOf(peer)}? Опишите причину (необязательно):`, '')
    if (reason === null) return // отмена
    try {
      await api.report('user', userId, reason || '', token)
      window.alert('Жалоба отправлена — модераторы её рассмотрят.')
    } catch {
      window.alert('Не удалось отправить жалобу')
    }
  }
  async function blockAndLeave() {
    setMoreOpen(false)
    if (!window.confirm(`Заблокировать ${nameOf(peer)}? Вы перестанете получать сообщения и звонки, дружба будет удалена.`)) return
    try {
      await api.blockUser(userId, token)
      void nav('/messages')
    } catch {
      window.alert('Не удалось заблокировать пользователя')
    }
  }
  async function togglePin(m: DMMessage) {
    try {
      const r = await api.togglePinDm(m.id, token)
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, pinned: r.pinned } : x)))
      const d = await api.getPinnedDms(userId, token)
      setPinnedMsgs(await decryptList<DMMessage>(userId, d.messages || []))
    } catch {
      /* игнор */
    }
  }
  // Прокрутка к закреплённому сообщению или исходнику ответа. Если оно старше
  // загруженной истории, страницы будут догружаться до нужного id.
  function revealMessage(id: string): boolean {
    const el = document.querySelector(`[data-mid="${id}"]`)
    if (!el) return false
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.add('ms-row-flash')
    setTimeout(() => el.classList.remove('ms-row-flash'), 1600)
    return true
  }
  function scrollToMessage(id: string) {
    const clearingSearch = !!searchQuery
    setSearchQuery('')
    if (revealMessage(id)) return
    pendingScrollIdRef.current = id
    if (clearingSearch) return
    if (hasMore && !loadingOlderRef.current) void loadOlderMessages()
    else if (!hasMore) pendingScrollIdRef.current = null
  }
  useEffect(() => {
    const id = pendingScrollIdRef.current
    if (!id) return
    const frame = requestAnimationFrame(() => {
      if (revealMessage(id)) {
        pendingScrollIdRef.current = null
      } else if (hasMore && !loadingOlder && !historyError) {
        void loadOlderMessages()
      } else if (!hasMore) {
        pendingScrollIdRef.current = null
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [messages, hasMore, loadingOlder, historyError, searchQuery, loadOlderMessages])

  function closeSearch() {
    searchRunRef.current += 1
    searchLoadingRef.current = false
    setSearchOpen(false)
    setSearchQuery('')
    setSearchLoading(false)
    setSearchError('')
  }

  function openSearchResult(messageId: string) {
    closeSearch()
    pendingScrollIdRef.current = messageId
    requestAnimationFrame(() => {
      if (revealMessage(messageId)) pendingScrollIdRef.current = null
    })
  }

  async function prepareAttachment(file: File): Promise<PendingDmAttachment> {
    const prepared = await downscaleImage(file)
    const previewUrl = prepared.type.startsWith('image/') ? URL.createObjectURL(prepared) : null
    try {
      if (e2eStatus === 'active') {
        // Шифруем файл одноразовым ключом ДО загрузки — сервер увидит только шифротекст.
        const { blob, keyB64 } = await encryptFile(prepared)
        const attachment = await api.uploadFile(new File([blob], prepared.name, { type: prepared.type }), token)
        return { attachment, fileKey: keyB64, previewUrl }
      }
      const attachment = await api.uploadFile(prepared, token)
      return { attachment, fileKey: null, previewUrl }
    } catch (error) {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      throw error
    }
  }

  async function uploadAttachments(files: File[]) {
    if (uploading || files.length === 0) return
    const available = MAX_PENDING_ATTACHMENTS - pendingFilesRef.current.length
    if (available <= 0) {
      setUploadError(`Можно отправить не больше ${MAX_PENDING_ATTACHMENTS} файлов за раз`)
      return
    }
    const selected = files.slice(0, available)
    // Не грузим заведомо большие файлы: сервер всё равно отдаст 413, а так пользователь
    // видит причину сразу, не дожидаясь заливки.
    const withinLimit = selected.filter((file) => file.size <= MAX_ATTACHMENT_BYTES)
    const tooLarge = selected.length - withinLimit.length
    const uploaded: PendingDmAttachment[] = []
    let failed = 0
    setUploadError('')
    setUploading(true)
    try {
      for (const file of withinLimit) {
        try {
          uploaded.push(await prepareAttachment(file))
        } catch {
          failed += 1
        }
      }
      if (uploaded.length > 0) {
        setPendingFiles((current) => {
          const next = [...current, ...uploaded]
          pendingFilesRef.current = next
          return next
        })
      }
      const skipped = files.length - selected.length
      if (failed || tooLarge || skipped) {
        const parts = []
        if (failed) parts.push(`Не удалось загрузить: ${failed}`)
        if (tooLarge) parts.push(`Больше ${MAX_ATTACHMENT_MB} МБ: ${tooLarge}`)
        if (skipped) parts.push(`Лимит — ${MAX_PENDING_ATTACHMENTS} файлов`)
        setUploadError(parts.join('. '))
      }
    } finally {
      setUploading(false)
    }
  }

  function clearPendingFiles() {
    pendingFilesRef.current.forEach((item) => item.previewUrl && URL.revokeObjectURL(item.previewUrl))
    pendingFilesRef.current = []
    setPendingFiles([])
  }

  function removePendingFile(index: number) {
    setPendingFiles((current) => {
      const removed = current[index]
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
      const next = current.filter((_, itemIndex) => itemIndex !== index)
      pendingFilesRef.current = next
      return next
    })
    setUploadError('')
  }

  function handleFilePick(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    void uploadAttachments(files)
  }
  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (editingMessage) return
    const items = e.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (it.kind === 'file' && it.type.startsWith('image/')) {
        const file = it.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      e.preventDefault()
      void uploadAttachments(files)
    }
  }

  // --- Голосовые сообщения ---
  function recMime(): string {
    const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    for (const c of cands) if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(c)) return c
    return ''
  }
  function stopRecTracks() {
    recStreamRef.current?.getTracks().forEach((t) => t.stop())
    recStreamRef.current = null
    clearInterval(recTimerRef.current)
    setRecording(false)
  }
  async function startRecording() {
    if (recording) return
    setUploadError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      recStreamRef.current = stream
      const mime = recMime()
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recChunksRef.current = []
      recCancelRef.current = false
      mr.ondataavailable = (e) => {
        if (e.data && e.data.size) recChunksRef.current.push(e.data)
      }
      mr.onstop = onRecordStop
      mediaRecorderRef.current = mr
      mr.start()
      setRecording(true)
      setRecordSeconds(0)
      let sec = 0
      recTimerRef.current = setInterval(() => {
        sec += 1
        setRecordSeconds(sec)
        if (sec >= 300) sendRecording() // мягкий предел ~5 мин (и так есть лимит 10 МБ)
      }, 1000)
    } catch {
      setUploadError('Нет доступа к микрофону')
    }
  }
  function cancelRecording() {
    recCancelRef.current = true
    mediaRecorderRef.current?.stop() // → onRecordStop (отбросит)
  }
  function sendRecording() {
    if (!recording) return
    recCancelRef.current = false
    mediaRecorderRef.current?.stop() // → onRecordStop (загрузит и отправит)
  }
  async function onRecordStop() {
    const mime = mediaRecorderRef.current?.mimeType || 'audio/webm'
    const cancelled = recCancelRef.current
    const chunks = recChunksRef.current
    recChunksRef.current = []
    stopRecTracks()
    if (cancelled || chunks.length === 0) return
    const blob = new Blob(chunks, { type: mime })
    const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm'
    const file = new File([blob], `Голосовое сообщение.${ext}`, { type: mime.split(';')[0] })
    setVoiceSending(true)
    try {
      let res: Attachment
      let fileKey: string | undefined
      if (e2eStatus === 'active') {
        const enc = await encryptFile(file)
        res = await api.uploadFile(new File([enc.blob], file.name, { type: file.type }), token)
        fileKey = enc.keyB64
      } else {
        res = await api.uploadFile(file, token)
      }
      const selectedReply = replyTo
      setReplyTo(null)
      await enqueueDm('', res, undefined, selectedReply, fileKey) // отправляем сразу как голосовое (audio-вложение)
    } catch {
      setUploadError('Не удалось отправить голосовое')
    } finally {
      setVoiceSending(false)
    }
  }
  function fmtRec(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }
  const canSubmitMessage = editingMessage
    ? !!text.trim() && text.trim() !== editingMessage.content.trim()
    : !!text.trim() || pendingFiles.length > 0
  // Остановить запись/освободить микрофон при уходе со страницы
  useEffect(() => {
    return () => {
      recStreamRef.current?.getTracks().forEach((t) => t.stop())
      clearInterval(recTimerRef.current)
    }
  }, [])

  const sq = searchQuery.trim().toLocaleLowerCase('ru-RU')

  useEffect(() => {
    searchMessageCountRef.current = messages.length
  }, [messages.length])

  // E2EE не позволяет серверу прочитать запрос и текст сообщений. Поэтому при первом
  // содержательном запросе догружаем зашифрованные страницы, расшифровываем их здесь и
  // строим полный индекс только в памяти текущего клиента.
  useEffect(() => {
    const runId = ++searchRunRef.current
    if (!searchOpen || sq.length < 2 || historyLoading || !hasMore || !nextCursor) {
      if (!searchOpen || sq.length < 2) {
        searchLoadingRef.current = false
        setSearchLoading(false)
        setSearchError('')
      }
      return
    }

    let cancelled = false
    const requestedUserId = userId
    const initialCursor = nextCursor
    searchLoadingRef.current = true
    setSearchLoading(true)
    setSearchError('')
    const timer = setTimeout(() => {
      void (async () => {
        let cursor: string | null = initialCursor
        let more = true
        let totalScanned = searchMessageCountRef.current
        let olderMessages: DMMessage[] = []
        setSearchScanned(totalScanned)

        try {
          while (cursor && more && !cancelled && searchRunRef.current === runId) {
            const page = await api.getDmMessages(requestedUserId, token, cursor, 100)
            const decrypted = await decryptList<DMMessage>(requestedUserId, page.messages || [])
            const older = withDeliveryFromRead(decrypted, meId, page.peerReadAt ?? null)
            olderMessages = [...older, ...olderMessages]
            totalScanned += older.length
            if (!cancelled && searchRunRef.current === runId) setSearchScanned(totalScanned)

            more = !!page.hasMore
            cursor = page.nextCursor || null
            if (older.length === 0) break
          }

          if (cancelled || searchRunRef.current !== runId || activeUserIdRef.current !== requestedUserId) return
          setMessages((prev) => {
            const known = new Set(prev.map((message) => message.id))
            return [...olderMessages.filter((message) => !known.has(message.id)), ...prev]
          })
          setHasMore(more)
          setNextCursor(cursor)
        } catch {
          if (!cancelled && searchRunRef.current === runId)
            setSearchError('Не удалось проверить всю историю')
        } finally {
          if (!cancelled && searchRunRef.current === runId) {
            searchLoadingRef.current = false
            setSearchLoading(false)
          }
        }
      })()
    }, 300)

    return () => {
      cancelled = true
      clearTimeout(timer)
      if (searchRunRef.current === runId) {
        searchLoadingRef.current = false
        setSearchLoading(false)
      }
    }
  }, [searchOpen, sq, userId, token, historyLoading, hasMore, nextCursor, meId, searchRetryKey])

  async function loadAllMedia(): Promise<ChatMediaItem[]> {
    const media: DMMessage[] = []
    let cursor: string | null = null
    let more = true

    while (more) {
      const page = await api.getDmMessages(userId, token, cursor || undefined, 100)
      const decrypted = await decryptList<DMMessage>(userId, page.messages || [])
      media.push(...decrypted.filter(hasChatMedia))
      more = !!page.hasMore
      cursor = page.nextCursor || null
      if (!cursor) break
    }

    return media
  }

  const searchResults = sq
    ? messages
        .filter((message) => {
          if (message.deletedAt) return false
          const searchable = `${message.content}\n${message.attachmentName || ''}`.toLocaleLowerCase('ru-RU')
          return searchable.includes(sq)
        })
        .reverse()
    : []

  // Сборка ленты: разделители по дням + пузырьки
  const membersMap = new Map<string, { username: string; displayName?: string | null }>()
  if (user) {
    membersMap.set(user.id, { username: user.username, displayName: user.displayName })
  }
  friends.forEach((f) => {
    membersMap.set(f.id, { username: f.username, displayName: f.displayName })
  })
  messages.forEach((m) => {
    if (m.sender) {
      membersMap.set(m.sender.id, { username: m.sender.username, displayName: m.sender.displayName })
    }
    if (m.replyTo?.sender) {
      membersMap.set(m.replyTo.sender.id, { username: m.replyTo.sender.username, displayName: m.replyTo.sender.displayName })
    }
  })

  const items: ReactNode[] = []
  let lastDay = ''
  for (const m of messages) {
    const day = formatDayLabel(m.createdAt)
    if (day !== lastDay) {
      items.push(
        <div className="ms-day" key={'day-' + m.id}>
          {day}
        </div>
      )
      lastDay = day
    }
    const own = m.senderId === meId
    // Ищем приглашение только в живом тексте: у удалённого сообщения содержимого нет,
    // а поиск по переписке подсвечивает совпадения в исходном тексте.
    const invite = m.deletedAt || sq ? null : findInviteInText(m.content)

    // Пропущенный звонок — не сообщение, а отметка о событии: без пузыря, аватарки и
    // действий (отвечать, реагировать и закреплять тут нечего). Зато с кнопкой
    // «Перезвонить» — за ней сюда и приходят.
    if (m.kind === 'missed_call') {
      items.push(
        <div className="ms-system" key={m.id} data-mid={m.id}>
          <Icon name="phone" size={14} className="ms-system-ic" />
          <span>{own ? 'Вы звонили — не дозвонились' : 'Пропущенный звонок'}</span>
          <span className="ms-system-time">{formatTime(m.createdAt)}</span>
          {!own && (
            <button type="button" className="ms-system-action" onClick={() => voice.startCall(peer)}>
              Перезвонить
            </button>
          )}
        </div>
      )
      continue
    }

    items.push(
      <div className={cx('ms-row', own && 'own', m.pinned && 'pinned')} key={m.id} data-mid={m.id}>
        {own && !m.deletedAt && m.delivery !== 'sending' && m.delivery !== 'error' && (
          <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => openMessageMenuFromButton(event, m)}>⋯</button>
        )}
        <div className="ms-message">
          {copyAction?.messageId === m.id && (
            <button
              type="button"
              className={cx('ms-copy-action', copyAction.copied && 'copied')}
              onClick={() => void runCopyAction()}
            >
              <Icon name={copyAction.copied ? 'check' : 'copy'} size={14} />
              {copyAction.copied ? 'Скопировано' : copyAction.label}
            </button>
          )}
          <div
            className={cx(
              'ms-bubble',
              m.deletedAt && 'deleted',
              // Одна гифка/стикер без ответа и вложений — без пузыря (media-only)
              !m.deletedAt && !m.attachmentUrl && !m.replyTo && !!m.content && isGifOnly(m.content) && 'media-only',
              // Стикер компактнее гифки — пузырь не растягивается на мобильную ширину
              !m.deletedAt && !m.attachmentUrl && !m.replyTo && !!m.content && isStickerOnly(m.content) && 'sticker-only',
              // Сообщение из одних эмодзи — тоже без фиолетового пузыря, только крупные эмодзи
              !m.deletedAt && !m.attachmentUrl && !m.replyTo && !!m.content && isEmojiOnly(m.content) && 'emoji-only',
              // Картинка/видео и карточка приглашения — от пузыря только тонкий контур
              !m.deletedAt && (!!invite || isVisualAttachment(m)) && 'slim'
            )}
            onClick={(event) => scheduleMessageMenu(event, m)}
            onMouseUp={(event) => showCopyAction(event, m)}
            onDoubleClick={(event) => replyOnDoubleClick(event, m)}
            onContextMenu={(event) => openMessageMenu(event, m)}
          >
          {!m.deletedAt && m.replyTo && (
            <ReplyQuote
              name={nameOf(m.replyTo.sender)}
              preview={replyPreviewText(m.replyTo)}
              onClick={() => scrollToMessage(m.replyTo!.id)}
            />
          )}
          {m.deletedAt ? (
            <span className="ms-deleted-text">Сообщение удалено</span>
          ) : (
            <>
              {invite ? (
                // Приглашение показываем карточкой, а саму ссылку из текста убираем:
                // длинный /#/join/КОД в переписке не читают, по нему щёлкают вслепую.
                <>
                  {invite.text && <span data-i18n-skip>{renderContent(invite.text, membersMap, undefined, undefined, undefined, token)}</span>}
                  <InviteCard code={invite.code} />
                </>
              ) : (
                // При поиске показываем оригинал: подсветка совпадений считается по
                // исходному тексту, в переводе искомых слов может не быть вовсе.
                m.content && (sq && m.content.toLocaleLowerCase('ru-RU').includes(sq) ? (
                  <span data-i18n-skip>{highlight(m.content, sq)}</span>
                ) : (
                  <MessageText
                    text={m.content}
                    own={own}
                    render={(value) => renderContent(value, membersMap, undefined, undefined, undefined, token)}
                  />
                ))
              )}
              {m.attachmentUrl && (
                <DmAttachmentView
                  url={m.attachmentUrl}
                  fileKey={m.fileKey}
                  mimeType={m.attachmentType || ''}
                  name={m.attachmentName || 'файл'}
                />
              )}
            </>
          )}
          {m.editedAt && !m.deletedAt && <span className="ms-edited">изменено</span>}
          <span className="ms-time">{formatTime(m.createdAt)}</span>
            {own && (
              m.delivery === 'error' ? (
                <button
                  type="button"
                  className="ms-delivery error"
                  title="Не отправлено — нажмите, чтобы повторить"
                  aria-label="Повторить отправку"
                  onClick={() => retryMessage(m)}
                >
                  <Icon name="retry" size={12} />
                </button>
              ) : m.delivery === 'sending' ? (
                <span className="ms-delivery sending" title="Отправляется">
                  <Icon name="clock" size={13} />
                </span>
              ) : m.delivery === 'read' ? (
                <span className="ms-delivery read" title="Прочитано">
                  <Icon name="check-double" size={15} />
                </span>
              ) : (
                <span className="ms-delivery" title="Доставлено">
                  <Icon name="check" size={14} />
                </span>
              )
            )}
          </div>
          {!m.deletedAt && (
            <MessageReactions reactions={m.reactions} onToggle={(emoji) => void toggleDmReaction(m, emoji)} />
          )}
        </div>
        {!own && !m.deletedAt && m.delivery !== 'sending' && m.delivery !== 'error' && (
          <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => openMessageMenuFromButton(event, m)}>⋯</button>
        )}
      </div>
    )
  }

  const right = (
    <div>
      <div className="ms-info-head">
        <ExpandableAvatar name={nameOf(peer)} url={peer.avatarUrl} size={64} online={isOnline} />
        <div className="ms-info-name">{nameOf(peer)}</div>
        <div className={cx('ms-info-status', isOnline && 'online')}>
          {isOnline ? statusOf(userId) || 'в сети' : lastSeenLabel(userId, peer.lastSeenAt)}
        </div>
      </div>

      {isFriend && (
        <>
          <div className="ms-info-sec">Ник для друга</div>
          <input
            className="ms-info-nick"
            value={nicknames[userId] || ''}
            onChange={(e) => setFriendNickname(userId, e.target.value)}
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
                <div className="ms-pinned-body" onClick={() => scrollToMessage(m.id)} title="Перейти к сообщению">
                  <div className="ms-pinned-text">
                    {m.content ? renderContent(m.content, membersMap) : (m.attachmentUrl ? `📎 ${m.attachmentName || 'вложение'}` : '')}
                  </div>
                  <div className="ms-pinned-meta">
                    {nameOf(m.sender)} · {formatTime(m.createdAt)}
                  </div>
                </div>
                <button className="ms-pinned-unpin" title="Открепить" onClick={() => togglePin(m)}>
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
              <button className="ms-common-server" key={s.id} onClick={() => nav(`/communities/${s.id}`)}>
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
        items={messages.filter(hasChatMedia)}
        loadAll={loadAllMedia}
        token={token}
      />
    </div>
  )
  const sidebar = isMobile ? undefined : <MessagesSidebar />

  return (
    <>
      <PageShell sidebar={sidebar} right={isMobile ? undefined : right} className="ms-dlg-shell" centerClassName="ms-center">
        <ChatFileDropZone
          className="ms-dlg chat-enter"
          disabled={uploading || !!editingMessage}
          onFiles={(files) => void uploadAttachments(files)}
          key={userId}
        >
        <div className="ms-dlg-head">
          {isMobile && (
            <button className="ms-back" onClick={() => nav('/messages')} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
          )}
          <button
            type="button"
            className="ms-peer-avatar-btn"
            aria-label={`Открыть профиль ${nameOf(peer)}`}
            onClick={() => (isMobile ? setInfoOpen(true) : setProfileOpen(true))}
          >
            <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={40} online={isOnline} />
          </button>
          <div
            className="ms-dlg-meta"
            onClick={isMobile ? () => setInfoOpen(true) : undefined}
            style={isMobile ? { cursor: 'pointer' } : undefined}
          >
            <div className="ms-dlg-name">{nameOf(peer)}</div>
            <div className={cx('ms-dlg-status', isOnline && 'online')}>
              {isOnline ? statusOf(userId) || 'в сети' : lastSeenLabel(userId, peer.lastSeenAt)}
            </div>
          </div>
          <div className="ms-dlg-actions">
            {e2eStatus === 'active' ? (
              <button
                type="button"
                className={cx('ms-e2e', 'active', e2eVerified && 'verified')}
                title={
                  e2eVerified
                    ? 'Сквозное шифрование активно, код безопасности сверен. Нажмите, чтобы посмотреть его снова'
                    : 'Сквозное шифрование активно — текст шифруется на устройстве. Ключ собеседника приходит с сервера: нажмите, чтобы сверить код безопасности'
                }
                onClick={() => setVerifyOpen(true)}
              >
                <Icon name="lock" size={14} />
              </button>
            ) : (
              <span
                className={cx('ms-e2e', e2eStatus)}
                title={
                  e2eStatus === 'peer-not-ready'
                    ? 'Собеседник ещё не настроил шифрование — сообщения защищены только на сервере'
                    : 'Шифрование недоступно на этом устройстве — попробуйте перезайти'
                }
              >
                <Icon name="lock" size={14} />
              </span>
            )}
            <button
              className={cx('ms-icon-btn', searchOpen && 'active')}
              title="Поиск по сообщениям"
              onClick={() => {
                if (searchOpen) return closeSearch()
                setSearchOpen(true)
                setSearchQuery('')
                setSearchError('')
                setSearchScanned(messages.length)
              }}
            >
              <Icon name="search" size={18} />
            </button>
            {isFriend && (
              <button className="ms-icon-btn ms-action-call" title="Позвонить" onClick={() => voice.startCall(peer)}>
                <Icon name="phone" size={18} />
              </button>
            )}
            <div className="ms-more-wrap">
              <button
                className={cx('ms-icon-btn', 'ms-action-more', moreOpen && 'active')}
                title="Ещё"
                onClick={() => setMoreOpen((o) => !o)}
              >
                <Icon name="dots" size={18} />
              </button>
              {moreOpen && (
                <>
                  <div className="ms-header-menu-backdrop" onClick={() => setMoreOpen(false)} />
                  <div className="ms-header-menu" role="menu" aria-label="Действия с пользователем">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileOpen(true)
                        setMoreOpen(false)
                      }}
                    >
                      <Icon name="friends" size={16} /> Профиль
                    </button>
                    {isFriend && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          toggleFavorite(userId)
                          setMoreOpen(false)
                        }}
                      >
                        <Icon name="star" size={16} className={favorites.has(userId) ? 'ms-menu-star-pinned' : undefined} /> {favorites.has(userId) ? 'Открепить' : 'Закрепить'}
                      </button>
                    )}
                    <button type="button" role="menuitem" onClick={reportUser}>
                      <Icon name="shield" size={16} /> Пожаловаться
                    </button>
                    <button type="button" role="menuitem" className="ms-header-menu-danger" onClick={clearConversation}>
                      <Icon name="trash" size={16} /> Удалить переписку
                    </button>
                    {isFriend && (
                      <button type="button" role="menuitem" className="ms-header-menu-danger" onClick={removeFriendAndLeave}>
                        <Icon name="close" size={16} /> Удалить из друзей
                      </button>
                    )}
                    <button type="button" role="menuitem" className="ms-header-menu-danger" onClick={blockAndLeave}>
                      <Icon name="close" size={16} /> Заблокировать
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {searchOpen && (
          <div className="ms-search-bar">
            <Icon name="search" size={16} />
            <input
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Поиск по переписке с ${nameOf(peer)}`}
            />
            {searchLoading ? (
              <span className="ms-search-progress" title="История расшифровывается только на этом устройстве">
                <span className="ms-search-spinner" /> {searchScanned}
              </span>
            ) : (
              sq.length >= 2 && <span className="ms-search-count">{searchResults.length}</span>
            )}
            <button
              type="button"
              className="ms-search-x"
              title="Закрыть поиск"
              onClick={closeSearch}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        {searchOpen && sq && (
          <div className="ms-search-results" aria-live="polite">
            {sq.length < 2 ? (
              <div className="ms-search-state">Введите хотя бы 2 символа для поиска по всей истории</div>
            ) : searchLoading ? (
              <div className="ms-search-state">
                <span className="ms-search-spinner" /> Проверяем всю переписку на этом устройстве…
              </div>
            ) : searchError ? (
              <div className="ms-search-state error">
                <span>{searchError}</span>
                <button type="button" onClick={() => setSearchRetryKey((key) => key + 1)}>
                  Повторить
                </button>
              </div>
            ) : searchResults.length === 0 ? (
              <div className="ms-search-state">Ничего не найдено</div>
            ) : (
              <>
                <div className="ms-search-summary">
                  Найдено: {searchResults.length}
                  {e2eStatus === 'active' && <span><Icon name="lock" size={12} /> поиск выполнен локально</span>}
                </div>
                <div className="ms-search-list">
                  {searchResults.map((message) => (
                    <button
                      type="button"
                      className="ms-search-result"
                      key={message.id}
                      onClick={() => openSearchResult(message.id)}
                    >
                      <span className="ms-search-result-meta">
                        {nameOf(message.sender)} · {formatDayLabel(message.createdAt)}, {formatTime(message.createdAt)}
                      </span>
                      <span className="ms-search-result-text">
                        {message.content.toLocaleLowerCase('ru-RU').includes(sq)
                          ? highlight(message.content, sq)
                          : `📎 ${message.attachmentName || 'Вложение'}`}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        <div className="ms-scrollwrap">
          <div className="ms-msgs" ref={msgsRef} onScroll={onMsgsScroll}>
            {(historyLoading || loadingOlder) && (
              <div className="ms-history-state">{historyLoading ? 'Загрузка переписки…' : 'Загрузка старых сообщений…'}</div>
            )}
            {historyError && <div className="ms-history-state error">{historyError}</div>}
            {!historyLoading && messages.length === 0 && !historyError && (
              <div className="ms-empty">Начните переписку с {nameOf(peer)} 👋</div>
            )}
            {items}
            <div ref={bottomRef} />
          </div>
          {showScrollBtn && (
            <button className="ms-scrolldown" onClick={scrollToBottom} title="Вниз" aria-label="Прокрутить вниз">
              <Icon name="chevron" size={20} />
              {newCount > 0 && <span className="ms-scrolldown-badge">{newCount > 9 ? '9+' : newCount}</span>}
            </button>
          )}
        </div>

        {peerTyping && <div className="ms-typing">{nameOf(peer)} печатает…</div>}

        {/* Ключ собеседника сменился с прошлого раза. Обычно это переустановка приложения,
            но выглядит ровно так же, как подмена ключа сервером, — поэтому говорим прямо
            и предлагаем сверить заново, а не гасим молча. */}
        {codeChanged && (
          <div className="ms-e2e-changed">
            <Icon name="shield" size={16} />
            <div>
              <strong>Код безопасности изменился</strong>
              <span>
                {nameOf(peer)} переустановил приложение или сменил устройство — либо ключ подменили. Сверьте код заново.
              </span>
            </div>
            <button type="button" className="ms-e2e-changed-check" onClick={() => setVerifyOpen(true)}>
              Проверить
            </button>
            <button type="button" title="Скрыть" aria-label="Скрыть" onClick={acceptChangedCode}>
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        <form className="ms-composer" onSubmit={send}>
          <input type="file" ref={fileInputRef} hidden multiple onChange={handleFilePick} />
          <ComposerBanner
            editing={!!editingMessage}
            editError={editError}
            reply={replyTo ? { name: nameOf(replyTo.sender), preview: replyPreviewText(replyTo) } : null}
            onCancelEdit={cancelEditing}
            onCancelReply={() => setReplyTo(null)}
          />
          {pickerTab && (
            <MediaPicker
              tab={editingMessage ? 'emoji' : pickerTab}
              onTabChange={setPickerTab}
              mediaEnabled={!editingMessage}
              onPickEmoji={(em) => setText((t) => t + em)}
              onPickGif={(gif) => sendGif(gif.url)}
              onClose={() => setPickerTab(null)}
            />
          )}
          {!editingMessage && pendingFiles.length > 0 && (
            <div className="ms-attach-list" aria-label="Выбранные файлы">
              {pendingFiles.map((item, index) => (
                <div className="ms-attach" key={`${item.attachment.url}:${index}`}>
                  {item.attachment.type.startsWith('image/') ? (
                    // Локальный blob-превью, а не серверный URL — при E2EE сервер хранит шифротекст.
                    <img className="ms-attach-thumb" src={item.previewUrl ?? fileUrl(item.attachment.url)} alt="" />
                  ) : (
                    <Icon name="link" size={16} />
                  )}
                  <span className="ms-attach-name">{item.attachment.name}</span>
                  <span className="ms-attach-size">{formatSize(item.attachment.size)}</span>
                  <button
                    type="button"
                    className="ms-attach-x"
                    title="Убрать"
                    aria-label={`Убрать ${item.attachment.name}`}
                    onClick={() => removePendingFile(index)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {!editingMessage && uploading && (
            <div className="ms-attach"><span className="ms-attach-load">Загрузка файлов…</span></div>
          )}
          {!editingMessage && uploadError && <div className="ms-attach-err">{uploadError}</div>}
          {voiceSending && (
            <div className="ms-attach">
              <span className="ms-attach-load">Отправка голосового…</span>
            </div>
          )}
          {recording ? (
            <div className="ms-rec-bar">
              <button type="button" className="ms-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
                <Icon name="trash" size={20} />
              </button>
              <div className="ms-rec-info">
                <span className="ms-rec-dot" />
                Запись… {fmtRec(recordSeconds)}
              </div>
              <button type="button" className="ms-send" title="Отправить голосовое" onClick={sendRecording}>
                <Icon name="send" size={20} />
              </button>
            </div>
          ) : (
            <div className="ms-comp-row">
              <button
                type="button"
                className="ms-comp-ic"
                title="Прикрепить файл"
                disabled={!!editingMessage}
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="paperclip" size={20} />
              </button>
              <div className={'ms-comp-field' + (multiline ? ' multiline' : '')}>
                <textarea
                  ref={textareaRef}
                  value={text}
                  rows={1}
                  // Мобилка: клавиатура сжимает экран — доматываем чат к последнему сообщению
                  onFocus={() => {
                    if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
                  }}
                  onPointerDown={() => {
                    if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
                  }}
                  onChange={(e) => {
                    setText(e.target.value)
                    if (e.target.value) notifyDmTyping(userId)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && editingMessage) {
                      e.preventDefault()
                      cancelEditing()
                      return
                    }
                    if (e.key === 'Escape' && replyTo) {
                      e.preventDefault()
                      setReplyTo(null)
                      return
                    }
                    // Десктоп: Enter — отправить, Shift+Enter — перенос строки.
                    // Мобилка: Enter всегда переносит строку (отправка кнопкой), чтобы можно
                    // было писать в несколько строк. isComposing — не рвать ввод через IME.
                    if (!isMobile && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      submit()
                    }
                  }}
                  onPaste={handlePaste}
                  placeholder={editingMessage ? 'Измените сообщение…' : isMobile ? 'Сообщение…' : `Сообщение для ${nameOf(peer)}`}
                />
                <button
                  type="button"
                  className="ms-comp-emoji"
                  title="Эмодзи, GIF и стикеры"
                  data-picker-toggle
                  onClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
                >
                  <Icon name="smile" size={20} />
                </button>
              </div>
              <button
                type={canSubmitMessage ? 'submit' : 'button'}
                className="ms-send"
                disabled={uploading || voiceSending || editingBusy || (!!editingMessage && !canSubmitMessage)}
                title={editingMessage ? 'Сохранить изменения' : canSubmitMessage ? 'Отправить' : 'Записать голосовое'}
                onClick={canSubmitMessage || editingMessage ? undefined : startRecording}
              >
                <Icon name={editingMessage || canSubmitMessage ? 'send' : 'mic'} size={20} />
              </button>
            </div>
          )}
        </form>
        </ChatFileDropZone>
      </PageShell>

      {menuFor && (
        <>
          <div
            className="ms-ctx-backdrop"
            onClick={() => setMenuFor(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMenuFor(null)
            }}
          />
          <div className="ms-ctx" style={{ left: menuFor.x, top: menuFor.y }} role="menu">
            <div className="ms-ctx-reactions" aria-label="Быстрые реакции">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  type="button"
                  className={menuFor.msg.reactions?.some((reaction) => reaction.emoji === emoji && reaction.mine) ? 'mine' : ''}
                  key={emoji}
                  title={`Реакция ${emoji}`}
                  onClick={() => void toggleDmReaction(menuFor.msg, emoji)}
                >
                  <EmojiImg em={emoji} />
                </button>
              ))}
            </div>
            <div className="ms-ctx-divider" />
            {!!menuFor.msg.content && (
              <button
                type="button"
                onClick={() => {
                  const content = menuFor.msg.content
                  setMenuFor(null)
                  void copyText(content)
                }}
              >
                <Icon name="copy" size={16} /> Копировать
              </button>
            )}
            <button type="button" onClick={() => { beginReply(menuFor.msg); setMenuFor(null) }}>
              <Icon name="reply" size={16} /> Ответить
            </button>
            {menuFor.msg.senderId === meId && !!menuFor.msg.content && (
              <button type="button" onClick={() => { beginEdit(menuFor.msg); setMenuFor(null) }}>
                <Icon name="edit" size={16} /> Изменить
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const m = menuFor.msg
                setMenuFor(null)
                void togglePin(m)
              }}
            >
              <Icon name="pin" size={16} /> {menuFor.msg.pinned ? 'Открепить' : 'Закрепить'}
            </button>
            {menuFor.msg.senderId === meId && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const m = menuFor.msg
                  setMenuFor(null)
                  void removeDmMessage(m)
                }}
              >
                <Icon name="trash" size={16} /> Удалить
              </button>
            )}
          </div>
        </>
      )}

      {profileOpen && (
        <Modal title="Профиль" onClose={() => setProfileOpen(false)}>
          <div className="fr-profile">
            <ExpandableAvatar name={nameOf(peer)} url={peer.avatarUrl} size={72} online={isOnline} />
            <div className="fr-profile-name">{nameOf(peer)}</div>
            <div className={cx('fr-profile-status', isOnline && 'online')}>
              {isOnline ? statusOf(userId) || 'в сети' : lastSeenLabel(userId, peer.lastSeenAt)}
            </div>
          </div>
        </Modal>
      )}

      {verifyOpen && (
        <E2eeVerifyModal
          meId={user.id}
          peerId={userId}
          peerName={nameOf(peer)}
          onClose={() => setVerifyOpen(false)}
          onVerifiedChange={(verified) => {
            setE2eVerified(verified)
            // Сверили новый код — предупреждать о его смене больше не о чем.
            if (verified) acceptChangedCode()
          }}
        />
      )}

      {isMobile && infoOpen && <MobileInfoSheet onClose={() => setInfoOpen(false)}>{right}</MobileInfoSheet>}
    </>
  )
}

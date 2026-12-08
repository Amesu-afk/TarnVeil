import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { keepComposerFocusOnPointerDown, keepFocusOnMouseDown, refocusComposer } from '../lib/composerFocus'
import { dmForwardOptions } from '../lib/dmForward'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import Modal from '../components/ui/Modal'
import MediaPicker, { mediaPickerRecentlyUsed, type MediaTab } from '../components/MediaPicker'
import { pinChatToBottomDuringLayout } from '../lib/platform/keyboardScroll'
import { captureHistoryScroll, restoreHistoryScroll, type HistoryScrollAnchor } from '../lib/platform/historyScroll'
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
import { confirmBlockUser, confirmClearConversation, confirmRemoveFriend } from '../lib/relationshipPrompts'
import { notifyDialog, promptDialog } from '../components/ui/Dialogs'
import Popover from '../components/ui/Popover'
import Skeleton from '../components/ui/Skeleton'
import { api, fileUrl } from '../lib/net/api'
import { decryptList, getStatus, encryptFile, safetyCode, secretStatusFor, type SecretKeyStatus } from '../lib/crypto/e2ee'
import { VIDEO_CIRCLE_NAME, isVideoCircle } from '../lib/videoCircle'
import { animateCircleDeletion, type DeletionAnimation } from '../lib/circleDeletion'
import { CircleCameraSwitchError, createCircleCapture, type CircleCapture, type CircleCameraFacing } from '../lib/circleCapture'
import E2eeVerifyModal, { readSeenCode, readVerifiedCode, rememberSeenCode } from '../components/E2eeVerifyModal'
import SecretKeySetupModal from '../components/SecretKeySetupModal'
import { downscaleImage } from '../lib/image'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_MB } from '../lib/uploadLimits'
import { formatDayLabel, formatSize, formatTime, isGifOnly, isStickerOnly, isEmojiOnly, renderContent } from '../lib/format'
import { HISTORY_WINDOW, HISTORY_WINDOW_STEP, maxWindowStart, normalizeWindowStart, windowStartForIndex } from '../lib/messageWindow'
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
import RecordWave from '../components/RecordWave'
import { useAppCtx } from '../app/AppContext'
import { type Attachment, type DMMessage, type DMReactionSummary, type PersonUser, useAppActions, useKnownUsers, useLastSeenLabel, usePresence } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import CallJoinBanner from '../components/chat/CallJoinBanner'
import { useIsMobile } from '../hooks/useIsMobile'
import { useHoldToRecord } from '../hooks/useHoldToRecord'
import { QUICK_REACTIONS } from '../lib/reactions'
import MessagesSidebar from './MessagesSidebar'
import './messages.css'

const MAX_PENDING_ATTACHMENTS = 10

// Эффект удаления: сам пузырь дробится на клоны-осколки и разлетается
// (см. playMessageDeletionAnimation) — декоративной сетки частиц больше нет.
const DELETE_ANIMATION_MS = 1200

// Прозрачный цвет (у пузыря-обводки заливки нет): rgba с нулевой альфой или ключевое
// слово. Песку такой «цвет» не годится — он был бы невидим.
function isTransparent(color: string): boolean {
  const value = color.trim().toLowerCase()
  return value === 'transparent' || /^rgba\(.+,\s*0(\.0+)?\)$/.test(value)
}

interface PendingDmAttachment {
  attachment: Attachment
  fileKey: string | null
  previewUrl: string | null
}

export default function DmPage() {
  const { userId = '' } = useParams()
  const [searchParams] = useSearchParams()
  // ?thread=secret — отдельный секретный чат с тем же собеседником: своя история,
  // всегда E2EE, без серверных превью. Остальное — обычный облачный чат.
  const thread = searchParams.get('thread') === 'secret' ? 'secret' : 'main'
  const { token, user } = useAppCtx()
  const meId = user.id
  const lastSeenLabel = useLastSeenLabel()
  const { socket, sendDm, editDm, deleteDm, markDmRead, setActiveDm, notifyDmTyping, setFriendNickname, favorites, toggleFavorite, removeFriend, deleteDmConversation } = useAppActions()
  const { friends, online, nameOf, nicknames, statusOf } = usePresence()
  const knownUsers = useKnownUsers()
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
  // Окно отрисованной истории: [windowStart, windowEnd). Всё остальное остаётся
  // в состоянии и доступно прокруткой/кнопкой, но не висит в DOM.
  const [windowStart, setWindowStart] = useState(0)
  const windowEnd = Math.min(messages.length, windowStart + HISTORY_WINDOW)
  const visibleMessages = messages.slice(windowStart, windowEnd)
  const windowShiftRef = useRef(false)
  const messageStateRef = useRef<DMMessage[]>([])
  messageStateRef.current = messages
  const [replyTo, setReplyTo] = useState<DMMessage | null>(null)
  // Контекстное меню сообщения (действия по клику/правой кнопке/тапу) — позиция у курсора
  const [menuFor, setMenuFor] = useState<{ msg: DMMessage; x: number; y: number } | null>(null)
  const [copyAction, setCopyAction] = useState<{ messageId: string; text: string; label: string } | null>(null)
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
  // Причина неудачной отправки словами. Пузырь и так краснеет, но «почему» в нём нет,
  // а без этого отказ по темпу («слишком часто») читается как сбой связи — и человек
  // жмёт «повторить» ровно тогда, когда ждать надо дольше. Так же сделано в группе.
  const [sendError, setSendError] = useState('')
  // Открытая вкладка поповера композера (эмодзи/гифки/стикеры); null — закрыт
  const [pickerTab, setPickerTab] = useState<MediaTab | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchScanned, setSearchScanned] = useState(0)
  const [searchError, setSearchError] = useState('')
  const [searchRetryKey, setSearchRetryKey] = useState(0)
  const [moreOpen, setMoreOpen] = useState(false)
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  // Десктоп: правая инфо-панель выезжает по клику на аватар/имя и прячется повторным кликом.
  const [desktopInfoOpen, setDesktopInfoOpen] = useState(false)
  // Удаляемые сообщения: гвард от двойного запуска анимации исчезновения (своё + эхо сокета).
  const fadingRef = useRef<Set<string>>(new Set())
  // Пока удаление подтверждается, реконнект/догрузка истории не должны заменить строку
  // на deletedAt-сообщение раньше, чем она успеет проиграть анимацию.
  const deletingMessageIdsRef = useRef<Set<string>>(new Set())
  // Класс удаления должен появиться сразу после подтверждения, до ответа API. Иначе socket
  // успевает заменить сообщение на deletedAt-версию, а React убирает строку раньше анимации.
  const [deletingMessageIds, setDeletingMessageIds] = useState<Set<string>>(new Set())
  const deletionTimersRef = useRef<Map<string, number>>(new Map())
  const deletionAnimationsRef = useRef<Map<string, DeletionAnimation[]>>(new Map())
  // Если сокет успел прислать deletedAt-версию, на время анимации оставляем исходное
  // содержимое пузыря, а не пустую серверную заглушку.
  const deletionSnapshotsRef = useRef<Map<string, DMMessage>>(new Map())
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
  const historyScrollRef = useRef<HistoryScrollAnchor | null>(null)
  const skipAutoScrollRef = useRef(false)
  const activeUserIdRef = useRef(userId)
  // Поток — часть открытого диалога: поздний ответ старого потока не должен
  // вливаться в ленту нового, хотя собеседник тот же.
  const activeThreadRef = useRef(thread)
  activeThreadRef.current = thread
  const catchUpAbortRef = useRef<AbortController | null>(null)
  const loadOlderAbortRef = useRef<AbortController | null>(null)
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

  // Режим выделения сообщений (вход по клику на часики): массовые копировать/переслать/удалить.
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [forwardOpen, setForwardOpen] = useState(false)
  // Ловим двойной тап вручную (dblclick на тач-экране не приходит): последний тап по строке.
  const lastTapRef = useRef<{ t: number; x: number; y: number; id: string } | null>(null)
  // После двойного тапа гасим следующий синтетический click, чтобы он не снял выделение.
  const swallowClickRef = useRef(false)
  // Диалог удаления: список id + галочка «удалить у всех».
  const [deleteDialog, setDeleteDialog] = useState<string[] | null>(null)
  const [deleteForAll, setDeleteForAll] = useState(false)
  // «Удалить только у меня» = локальное скрытие (одностороннего удаления на сервере нет).
  // Держим набор скрытых id в localStorage по паре собеседников, чтобы не возвращались.
  const hiddenKey = `dm-hidden:${meId}:${userId}`
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    try {
      const raw = localStorage.getItem(`dm-hidden:${meId}:${userId}`)
      setHiddenIds(new Set(raw ? (JSON.parse(raw) as string[]) : []))
    } catch {
      setHiddenIds(new Set())
    }
  }, [meId, userId])
  function hideForMe(id: string) {
    fadeOutMessage(id)
    setHiddenIds((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev).add(id)
      try {
        localStorage.setItem(hiddenKey, JSON.stringify([...next]))
      } catch {
        /* приватный режим / нет доступа — скрытие проживёт только до перезагрузки */
      }
      return next
    })
  }

  // Голосовые сообщения (MediaRecorder → загрузка как audio-вложение)
  const [recording, setRecording] = useState(false)
  const [recordSeconds, setRecordSeconds] = useState(0)
  const [voiceSending, setVoiceSending] = useState(false)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recChunksRef = useRef<Blob[]>([])
  const recStreamRef = useRef<MediaStream | null>(null)
  const recTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const recCancelRef = useRef(false)
  const recStartingRef = useRef(false)
  const recCaptureRevisionRef = useRef(0)
  const circleCaptureRef = useRef<CircleCapture | null>(null)
  const circleSwitchingRef = useRef(false)
  const [circleCameraFacing, setCircleCameraFacing] = useState<CircleCameraFacing>('user')
  const [circleCameraSwitching, setCircleCameraSwitching] = useState(false)

  // Видеосообщения-«кружки»: та же схема (MediaRecorder → video-вложение), но с камерой.
  // Переиспользуем recorder-рефы (одновременно идёт только одна запись); режим — в recModeRef.
  const [circleRecording, setCircleRecording] = useState(false)
  const [circleSending, setCircleSending] = useState(false)
  // На мобилке тап переключает микрофон/видео, удержание начинает запись.
  // На десктопе запись запускается кликом, режим меняется правым кликом.
  const [recordMode, setRecordMode] = useState<'mic' | 'video'>('mic')
  // clientId только что отправленных своих сообщений — для анимации «влёта». Держим класс
  // весь срок анимации, даже если сервер подтвердил доставку мгновенно (иначе класс
  // снимался бы вместе со сменой id и анимация обрывалась).
  // «Вылет из кнопки»: замеряем центр кнопки отправки в момент отправки и после появления
  // пузыря пускаем его от кнопки к своему месту (FLIP через Web Animations API).
  const sendBtnRef = useRef<HTMLButtonElement>(null)
  const recordCancelRef = useRef<HTMLButtonElement>(null)
  const flyQueueRef = useRef<{ clientId: string; from: { x: number; y: number } }[]>([])
  const recModeRef = useRef<'voice' | 'circle'>('voice')
  const circlePreviewRef = useRef<HTMLVideoElement>(null)

  // Собеседник: из друзей (там есть lastSeenAt) → из стабильного справочника → из сообщений → заглушка.
  const peer: PersonUser =
    friends.find((f) => f.id === userId) ||
    knownUsers.users[userId] ||
    messages.find((m) => m.senderId === userId)?.sender || { id: userId, username: 'Пользователь' }

  const isOnline = online.has(userId)
  const isFriend = friends.some((f) => f.id === userId)

  // Статус сквозного шифрования с этим собеседником — для индикатора и решения «шифровать ли файл».
  const [e2eStatus, setE2eStatus] = useState<'active' | 'peer-not-ready' | 'unavailable'>('peer-not-ready')
  const [secretStatus, setSecretStatus] = useState<SecretKeyStatus>('not-configured')
  const [secretSetupMode, setSecretSetupMode] = useState<'create' | 'restore' | null>(null)
  const [secretRefreshKey, setSecretRefreshKey] = useState(0)
  const threadE2eStatus: 'active' | 'peer-not-ready' | 'unavailable' =
    thread === 'secret'
      ? secretStatus === 'active'
        ? 'active'
        : secretStatus === 'peer-not-ready'
          ? 'peer-not-ready'
          : 'unavailable'
      : e2eStatus
  // История не должна перезагружаться при смене статуса ключа: эффект ниже читает
  // актуальное значение через ref, а не через зависимость.
  const threadE2eStatusRef = useRef(threadE2eStatus)
  useEffect(() => {
    threadE2eStatusRef.current = threadE2eStatus
  }, [threadE2eStatus])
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

  useEffect(() => {
    if (thread !== 'secret') return
    let cancelled = false
    void secretStatusFor(userId)
      .then((status) => !cancelled && setSecretStatus(status))
      .catch(() => {
        if (!cancelled) setSecretStatus('not-configured')
      })
    return () => {
      cancelled = true
    }
  }, [thread, userId, messages.length, secretRefreshKey])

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
    if (threadE2eStatus !== 'active') {
      setE2eVerified(false)
      return
    }
    let cancelled = false
    void safetyCode(userId, thread)
      .then((code) => {
        if (cancelled || !code) return
        setCurrentCode(code)
        setE2eVerified(readVerifiedCode(user.id, userId, thread) === code)
        const seen = readSeenCode(user.id, userId, thread)
        if (!seen) rememberSeenCode(user.id, userId, code, thread)
        else if (seen !== code) setCodeChanged(true)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [userId, user.id, thread, threadE2eStatus])

  // Принять новый ключ как текущий можно только после сверки кода (модалка
  // проверки): кнопка «Скрыть» убрана именно поэтому. Пока код не сверили,
  // отправка заблокирована — иначе плашка была бы предупреждением, которое
  // закрывают и шлют дальше уже, возможно, на ключ сервера.
  function acceptChangedCode() {
    if (currentCode) rememberSeenCode(user.id, userId, currentCode, thread)
    setCodeChanged(false)
  }
  const keyChangeBlocksSend = codeChanged

  // Открытый диалог отмечаем отдельно от загрузки истории: пока звонок раскрыт поверх
  // страницы, диалог не открыт, а когда звонок свернули — открыт снова, и перечитывать
  // ради этого всю переписку незачем.
  useEffect(() => {
    if (!userId || coveredByCall) return
    const conversationKey = thread === 'secret' ? `secret:${userId}` : userId
    setActiveDm(conversationKey)
    return () => setActiveDm(null)
  }, [userId, thread, coveredByCall, setActiveDm, markDmRead])

  // Загрузка истории
  useEffect(() => {
    if (!userId) return
    const timers = deletionTimersRef.current
    const animationsById = deletionAnimationsRef.current
    const fading = fadingRef.current
    const deletingIds = deletingMessageIdsRef.current
    const snapshots = deletionSnapshotsRef.current
    for (const timer of timers.values()) window.clearTimeout(timer)
    timers.clear()
    for (const animations of animationsById.values()) animations.forEach((animation) => animation.cancel())
    animationsById.clear()
    fading.clear()
    deletingIds.clear()
    snapshots.clear()
    setDeletingMessageIds(new Set())
    setMessages([])
    setWindowStart(0)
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
    const controller = new AbortController()
    api
      .getDmMessages(userId, token, undefined, 50, thread, controller.signal)
      .then(async (d) => {
        const decrypted = await decryptList<DMMessage>(userId, d.messages, thread) // снимаем E2E-шифрование истории
        const msgs = withDeliveryFromRead(decrypted, meId, d.peerReadAt ?? null)
        if (!cancelled) {
          setMessages((prev) => {
            const previousById = new Map(prev.map((message) => [message.id, message]))
            return msgs.map((message) => {
              const previous = previousById.get(message.id)
              return previous && deletingMessageIdsRef.current.has(message.id) && !previous.deletedAt && message.deletedAt
                ? deletionSnapshotsRef.current.get(message.id) ?? previous
                : message
            })
          })
          setHasMore(!!d.hasMore)
          setNextCursor(d.nextCursor || null)
          setWindowStart(Math.max(0, msgs.length - HISTORY_WINDOW))
          const hasEncrypted = msgs.some((message) => message.encrypted)
          if (!hasEncrypted || threadE2eStatusRef.current === 'active') markDmRead(userId, thread)
        }
      })
      .catch((error) => {
        if (cancelled || (error instanceof DOMException && error.name === 'AbortError')) return
        setMessages([])
        setHistoryError('Не удалось загрузить переписку')
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
      for (const animations of animationsById.values()) animations.forEach((animation) => animation.cancel())
      animationsById.clear()
      fading.clear()
      deletingIds.clear()
      snapshots.clear()
    }
  }, [userId, thread, token, meId, secretRefreshKey, markDmRead])

  // Общие сообщества + закреплённые сообщения (для инфо-панели)
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    const controller = new AbortController()
    api
      .getCommonServers(userId, token, controller.signal)
      .then((d) => {
        if (!cancelled) setCommonServers(d.servers || [])
      })
      .catch((error) => {
        if (!cancelled && !(error instanceof DOMException && error.name === 'AbortError')) setCommonServers([])
      })
    api
      .getPinnedDms(userId, token, thread, controller.signal)
      .then(async (d) => {
        const msgs = await decryptList<DMMessage>(userId, d.messages || [], thread)
        if (!cancelled) setPinnedMsgs(msgs)
      })
      .catch((error) => {
        if (!cancelled && !(error instanceof DOMException && error.name === 'AbortError')) setPinnedMsgs([])
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [userId, thread, token, secretRefreshKey])

  // Приём сообщений и индикатора «печатает» для ОТКРЫТОГО собеседника
  const fadeOutFromSocket = useEffectEvent((id: string) => fadeOutMessage(id))
  useEffect(() => {
    if (!socket) return
    async function onMsg(m: DMMessage) {
      const other = m.senderId === meId ? m.recipientId : m.senderId
      if (other !== userId || (m.thread === 'secret' ? 'secret' : 'main') !== thread) return
      const [openMessage] = await decryptList<DMMessage>(userId, [m], thread)
      if (openMessage.deletedAt) fadeOutFromSocket(openMessage.id)
      else setMessages((prev) => mergeDelivered(prev, { ...openMessage, delivery: 'sent' }))
      // «Прочитано» — только если переписку действительно видно: за развёрнутым звонком
      // страница закрыта, и отправитель получал бы две галочки за непрочитанное.
      if (m.senderId !== meId && !coveredByCallRef.current) markDmRead(userId, thread)
    }
    async function onUpdated(m: DMMessage) {
      const other = m.senderId === meId ? m.recipientId : m.senderId
      if (other !== userId || (m.thread === 'secret' ? 'secret' : 'main') !== thread) return
      const [openMessage] = await decryptList<DMMessage>(userId, [m], thread)
      // Удаление — плавно убираем сообщение, а не подменяем плашкой «удалено».
      if (openMessage.deletedAt) fadeOutFromSocket(openMessage.id)
      else setMessages((prev) => applyMessageUpdate(prev, openMessage))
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
    function onTyping(p: { fromUserId: string; thread?: 'main' | 'secret' }) {
      if (p.fromUserId !== userId || (p.thread ?? 'main') !== thread) return
      setPeerTyping(true)
      clearTimeout(typingTimer.current)
      typingTimer.current = setTimeout(() => setPeerTyping(false), 4000)
    }
    // Собеседник прочитал переписку — ставим «прочитано» (две галочки) своим сообщениям
    // вплоть до момента прочтения. Не трогаем «отправляется»/«ошибка».
    function onRead(p: { byUserId: string; at: string; thread?: 'main' | 'secret' }) {
      if (p.byUserId !== userId || (p.thread ?? 'main') !== thread) return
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
      catchUpAbortRef.current?.abort()
      const controller = new AbortController()
      catchUpAbortRef.current = controller
      try {
        const d = await api.getDmMessages(userId, token, undefined, 50, thread, controller.signal)
        const fresh = withDeliveryFromRead(await decryptList<DMMessage>(userId, d.messages, thread), meId, d.peerReadAt ?? null)
        if (activeUserIdRef.current !== userId || activeThreadRef.current !== thread) return
        setMessages((prev) => {
          const prevIds = new Set(prev.map((x) => x.id))
          const freshById = new Map(fresh.map((x) => [x.id, x]))
          let changed = false
          const merged = prev.map((x) => {
            const f = freshById.get(x.id)
            if (!f) return x
            if (deletingMessageIdsRef.current.has(x.id) && !x.deletedAt && f.deletedAt)
              return deletionSnapshotsRef.current.get(x.id) ?? x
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
        markDmRead(userId, thread)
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
      catchUpAbortRef.current?.abort()
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('dm_message', onMsg)
      socket.off('dm_message_updated', onUpdated)
      socket.off('dm_reactions_updated', onReactions)
      socket.off('dm_typing', onTyping)
      socket.off('dm_read', onRead)
    }
  }, [socket, userId, thread, token, meId, markDmRead])

  // Сброс состояния прокрутки при переходе в другой диалог
  useEffect(() => {
    justOpenedRef.current = true
    prevLenRef.current = 0
    loadingOlderRef.current = false
    historyScrollRef.current = null
    skipAutoScrollRef.current = false
    pendingScrollIdRef.current = null
    setShowScrollBtn(false)
    setNewCount(0)
  }, [userId, thread])

  const loadOlderMessages = useCallback(async () => {
    if (historyLoading || loadingOlderRef.current || searchLoadingRef.current || !hasMore || !nextCursor) return
    loadingOlderRef.current = true
    setLoadingOlder(true)
    setHistoryError('')
    const requestedUserId = userId
    const requestedThread = thread
    loadOlderAbortRef.current?.abort()
    const controller = new AbortController()
    loadOlderAbortRef.current = controller
    try {
      const d = await api.getDmMessages(
        requestedUserId,
        token,
        nextCursor,
        50,
        requestedThread,
        controller.signal
      )
      const decrypted = await decryptList<DMMessage>(requestedUserId, d.messages || [], requestedThread)
      if (activeUserIdRef.current !== requestedUserId || activeThreadRef.current !== requestedThread) return
      const older = withDeliveryFromRead(decrypted, meId, d.peerReadAt ?? null)
      if (older.length > 0) {
        historyScrollRef.current = captureHistoryScroll(msgsRef.current)
        skipAutoScrollRef.current = true
        setMessages((prev) => {
          const known = new Set(prev.map((m) => m.id))
          return [...older.filter((m) => !known.has(m.id)), ...prev]
        })
      }
      setHasMore(!!d.hasMore)
      setNextCursor(d.nextCursor || null)
    } catch (error) {
      if (
        !(error instanceof DOMException && error.name === 'AbortError') &&
        activeUserIdRef.current === requestedUserId &&
        activeThreadRef.current === requestedThread
      ) {
        setHistoryError('Не удалось загрузить более ранние сообщения')
      }
    } finally {
      if (activeUserIdRef.current === requestedUserId && activeThreadRef.current === requestedThread) {
        loadingOlderRef.current = false
        setLoadingOlder(false)
      }
    }
  }, [hasMore, historyLoading, meId, nextCursor, token, userId, thread])

  // После добавления старой страницы удерживаем видимое сообщение на месте.
  useLayoutEffect(() => {
    restoreHistoryScroll(msgsRef.current, historyScrollRef.current)
    historyScrollRef.current = null
  }, [messages])

  // На мобильном пикер встраивается под композером и отнимает высоту у ленты.
  // Доматываем после его фактического появления; ResizeObserver в helper поймает
  // и последующее расширение viewport после закрытия экранной клавиатуры.
  useLayoutEffect(() => {
    if (isMobile && pickerTab) pinChatToBottomDuringLayout(msgsRef.current)
  }, [isMobile, pickerTab])

  // «Вылет из кнопки»: как только пузырь только что отправленного сообщения появился в DOM,
  // пускаем его от центра кнопки отправки к своему месту — из маленького, растёт и доезжает.
  useLayoutEffect(() => {
    const queue = flyQueueRef.current
    if (queue.length === 0) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    flyQueueRef.current = []
    for (const { clientId, from } of queue) {
      const bubble = document.querySelector<HTMLElement>(`[data-mid="pending:${clientId}"] .ms-bubble`)
      if (!bubble) continue
      if (reduce) continue
      const r = bubble.getBoundingClientRect()
      const dx = from.x - (r.left + r.width / 2)
      const dy = from.y - (r.top + r.height / 2)
      bubble.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(0.2)`, opacity: 0, filter: 'blur(3px)' },
          { opacity: 1, offset: 0.45, filter: 'blur(0)' },
          { transform: 'translate(0, 0) scale(1)', opacity: 1, filter: 'blur(0)' },
        ],
        { duration: 480, easing: 'cubic-bezier(0.22, 1, 0.32, 1)' },
      )
    }
  }, [messages])

  // На высоком экране первая страница может не создать полосу прокрутки.
  // В таком случае автоматически добираем страницы, пока лента не заполнится.
  useEffect(() => {
    const el = msgsRef.current
    if (!historyLoading && !loadingOlder && hasMore && windowStart === 0 && el && el.scrollHeight <= el.clientHeight + 40) {
      void loadOlderMessages()
    }
  }, [historyLoading, loadingOlder, hasMore, messages.length, loadOlderMessages, windowStart])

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
      setWindowStart(Math.max(0, messages.length - HISTORY_WINDOW))
      pinChatToBottomDuringLayout(el, 5000)
      justOpenedRef.current = false
      setNewCount(0)
      setShowScrollBtn(false)
      return
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
    if (nearBottom || (grew && lastOwn)) {
      // Новое сообщение внизу: окно должно включать конец переписки.
      setWindowStart(Math.max(0, messages.length - HISTORY_WINDOW))
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }))
      setNewCount(0)
    } else if (grew) {
      setNewCount((c) => c + 1)
    }
  }, [messages, peerTyping, meId, isMobile])

  // После удаления сообщений окно не должно оказаться за концом списка.
  useEffect(() => {
    const maxStart = Math.max(0, messages.length - 1)
    if (windowStart > maxStart) setWindowStart(normalizeWindowStart(windowStart, messages.length))
  }, [messages.length, windowStart])

  // Слежение за прокруткой ленты — показать/скрыть кнопку «вниз» и сдвигать
  // окно истории страницами, не перерисовывая всю переписку.
  function shiftWindow(delta: number) {
    if (windowShiftRef.current) return
    const el = msgsRef.current
    if (!el) return
    const next = normalizeWindowStart(windowStart + delta, messages.length)
    if (next === windowStart) return
    windowShiftRef.current = true
    const anchor = captureHistoryScroll(el)
    setWindowStart(next)
    requestAnimationFrame(() => {
      restoreHistoryScroll(msgsRef.current, anchor)
      windowShiftRef.current = false
    })
  }
  function onMsgsScroll() {
    const el = msgsRef.current
    if (!el) return
    if (el.scrollTop < 120) {
      if (windowStart > 0) shiftWindow(-HISTORY_WINDOW_STEP)
      else void loadOlderMessages()
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
    if (nearBottom && windowEnd < messages.length) shiftWindow(HISTORY_WINDOW_STEP)
    setShowScrollBtn(!nearBottom || windowEnd < messages.length)
    if (nearBottom && windowEnd >= messages.length) setNewCount(0)
  }
  function scrollToBottom() {
    const maxStart = maxWindowStart(messages.length)
    if (windowStart !== maxStart) setWindowStart(maxStart)
    requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }))
    setNewCount(0)
    setShowScrollBtn(false)
  }
  function showEarlier() {
    shiftWindow(-HISTORY_WINDOW_STEP)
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
    // Свежая отправка (не повтор): запоминаем центр кнопки — от неё пузырь полетит на место.
    if (!existingClientId) {
      const btn = sendBtnRef.current?.getBoundingClientRect()
      if (btn) flyQueueRef.current.push({ clientId, from: { x: btn.left + btn.width / 2, y: btn.top + btn.height / 2 } })
    }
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
      thread,
      // Оптимистичный пузырь ещё не отправлен: флаг «зашифровано» придёт из ответа
      // сервера. Секретный поток шифруется до отправки и fail-closed, но рисовать
      // замок на неотправленном сообщении — обещание, которого пока нет.
      encrypted: false,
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
    setSendError('')
    try {
      const delivered = await sendDm(peer, openText, attachment, attachmentKey, clientId, reply?.id, thread)
      if (activeUserIdRef.current === userId && activeThreadRef.current === thread)
        setMessages((prev) => mergeDelivered(prev, delivered))
    } catch (reason) {
      if (activeUserIdRef.current === userId && activeThreadRef.current === thread) {
        setMessages((prev) =>
          prev.map((m) => (m.clientId === clientId ? { ...m, delivery: 'error' as const } : m))
        )
        setSendError(reason instanceof Error ? reason.message : 'Не удалось отправить сообщение')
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
    if (selectMode) return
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
    })
  }

  async function runCopyAction() {
    const action = copyAction
    if (!action) return
    await copyText(action.text)
    // Подсказка «Копировать ссылку» — не режим, а одноразовое действие: скопировали
    // и убрали, иначе она висела над сообщением и мешала читать переписку.
    setCopyAction((current) => (current && current.messageId === action.messageId && current.text === action.text ? null : current))
  }

  function canOpenMessageMenu(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    if (selectMode) return false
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

  function openMessageMenu(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    // Мобилка: долгое нажатие (contextmenu) = выделение сообщения, а не меню.
    if (isMobile) {
      if (selectMode) return
      if (m.delivery === 'sending' || m.delivery === 'error' || m.deletedAt) return
      if (mediaPickerRecentlyUsed()) return
      e.preventDefault()
      toggleSelect(m.id)
      return
    }
    clearTimeout(messageMenuTimerRef.current)
    if (!canOpenMessageMenu(e, m)) return
    e.preventDefault()
    showMessageMenu(m, e.clientX, e.clientY)
  }

  function openMessageMenuFromButton(e: MouseEvent<HTMLButtonElement>, m: DMMessage) {
    if (selectMode) return
    clearTimeout(messageMenuTimerRef.current)
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    showMessageMenu(m, rect.left, rect.bottom + 4)
  }

  function replyOnDoubleClick(e: MouseEvent<HTMLDivElement>, m: DMMessage) {
    clearTimeout(messageMenuTimerRef.current)
    // Двойной клик по кружку/видео — это play→пауза, а не «ответить»: не реагируем.
    if ((e.target as HTMLElement).closest('video')) return
    // Мобилка: dblclick на тач-экране почти не приходит — двойной тап ловим вручную по
    // touch-событиям (см. onTouchEnd у строки). Здесь на мобилке ничего не делаем.
    if (isMobile) return
    if (!canOpenMessageMenu(e, m)) return
    e.preventDefault()
    // Двойной клик нативно выделяет слово под курсором — убираем выделение, оно тут лишнее.
    window.getSelection()?.removeAllRanges()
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
      const updated = await editDm(peer, editingMessage.id, nextText, editingMessage.thread === 'secret' ? 'secret' : thread)
      setMessages((prev) => applyMessageUpdate(prev, updated))
      setPinnedMsgs((prev) => applyMessageUpdate(prev, updated))
      finishEditing()
    } catch (error) {
      setEditingBusy(false)
      setEditError(error instanceof Error ? error.message : 'Не удалось изменить сообщение')
    }
  }

  function findMessageRow(id: string): HTMLElement | null {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-mid]')).find((element) => element.dataset.mid === id) ?? null
  }

  function cancelMessageDeletionAnimation(id: string) {
    const animations = deletionAnimationsRef.current.get(id)
    if (!animations) return
    animations.forEach((animation) => animation.cancel())
    deletionAnimationsRef.current.delete(id)
  }

  // Снимок картинки/видео в том размере, в каком его видно на экране: из него потом
  // нарезаются песчинки. Чужой домен сделал бы canvas «грязным» — тогда снимка нет и
  // распад идёт обычным цветом.
  function mediaSnapshot(element: HTMLImageElement | HTMLVideoElement, width: number, height: number): string | null {
    if (width < 1 || height < 1) return null
    try {
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(width)
      canvas.height = Math.round(height)
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(element, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.72)
    } catch {
      return null
    }
  }

  function playMessageDeletionAnimation(id: string, row: HTMLElement | null) {
    if (!row || typeof row.animate !== 'function') return
    const animations: DeletionAnimation[] = []
    // Распад — чистая декорация: при просьбе убрать анимации сообщение просто гаснет и
    // сворачивается, без сотен разлетающихся частиц. Держим это ЗДЕСЬ, а не у вызывающего:
    // ветка удаления одна, и забыть про неё в новом месте было бы легко.
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    // Место под сообщением схлопываем к концу (когда осколки уже разлетелись).
    const rowH = row.getBoundingClientRect().height
    const bubble = row.querySelector<HTMLElement>('.ms-bubble')
    const circle = Boolean(bubble?.querySelector('.ms-video-circle'))
    const collapse: Keyframe[] = reduce
      ? [
          // Без осколков ждать нечего: гасим сразу и сворачиваем место.
          { maxHeight: `${rowH}px`, opacity: 1 },
          { maxHeight: `${rowH}px`, opacity: 0, offset: 0.4 },
          { maxHeight: '0px', marginTop: '-3px', opacity: 0 },
        ]
      : [
          { maxHeight: `${rowH}px` },
          { maxHeight: `${rowH}px`, offset: circle ? 0.8 : 0.72, easing: circle ? 'cubic-bezier(0.4, 0, 0.2, 1)' : 'linear' },
          { maxHeight: '0px', marginTop: '-3px' },
        ]
    animations.push(
      row.animate(collapse, {
        duration: DELETE_ANIMATION_MS,
        easing: circle && !reduce ? 'linear' : 'cubic-bezier(0.4, 0, 0.2, 1)',
        fill: 'forwards',
      })
    )
    if (!reduce && bubble && circle) {
      const effect = animateCircleDeletion(bubble, DELETE_ANIMATION_MS)
      if (effect) animations.push(effect)
      deletionAnimationsRef.current.set(id, animations)
      return
    }
    if (!reduce && bubble && bubble.offsetWidth > 0) {
      const parent = bubble.parentElement as HTMLElement
      if (getComputedStyle(parent).position === 'static') parent.style.position = 'relative'
      const bw = bubble.offsetWidth
      const bh = bubble.offsetHeight
      const bx = bubble.offsetLeft
      const by = bubble.offsetTop
      const overlay = document.createElement('div')
      overlay.className = 'ms-shatter-overlay'
      overlay.style.cssText = `position:absolute;left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px;pointer-events:none;z-index:5;`
      parent.appendChild(overlay)

      // Пузырь НЕ прячем сразу: «съедаем» его слева направо (clip с левого края), а песок
      // появляется на кромке разрушения. Так сообщение не превращается в песок мгновенно.
      const spread = DELETE_ANIMATION_MS * 0.62
      animations.push(
        bubble.animate(
          [{ clipPath: 'inset(0 0 0 0%)' }, { clipPath: 'inset(0 0 0 100%)' }],
          { duration: spread, easing: 'linear', fill: 'forwards' }
        )
      )

      // Песчинки: лёгкие div-квадратики цвета пузыря (не клоны — почти без нагрузки), мелкие,
      // с вариацией размера/яркости. Появляются по мере прохода кромки и улетают.
      // У пузыря со снимком заливки нет (от него остаётся только обводка), и песок такого
      // «цвета» был бы невидим — там песчинки берут свой кусок САМОЙ картинки. Кадр
      // снимаем в canvas заранее: пузырь исчезает раньше, чем осыпется песок, а у
      // зашифрованных вложений вместе с ним умирает и blob-ссылка на файл.
      const bubbleStyle = getComputedStyle(bubble)
      const grainColor = isTransparent(bubbleStyle.backgroundColor)
        ? isTransparent(bubbleStyle.borderTopColor)
          ? bubbleStyle.color
          : bubbleStyle.borderTopColor
        : bubbleStyle.backgroundColor
      const media = bubble.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')
      const bubbleRect = bubble.getBoundingClientRect()
      const mediaRect = media?.getBoundingClientRect()
      const mediaShot = media && mediaRect ? mediaSnapshot(media, mediaRect.width, mediaRect.height) : null
      const mx = mediaRect ? mediaRect.left - bubbleRect.left : 0
      const my = mediaRect ? mediaRect.top - bubbleRect.top : 0
      const mw = mediaRect?.width ?? 0
      const mh = mediaRect?.height ?? 0
      const cols = Math.max(12, Math.min(46, Math.round(bw / 4)))
      const rows = Math.max(5, Math.min(16, Math.round(bh / 4)))
      const cw = bw / cols
      const ch = bh / rows
      const cell = Math.min(cw, ch)
      // Кадр держим ОДНОЙ строкой в переменной оверлея. Раньше data URL снимка попадал в
      // cssText каждой песчинки — сотни копий одного base64 (у крупного фото это десятки
      // мегабайт строк на одно удаление).
      if (mediaShot !== null) overlay.style.setProperty('--ms-grain-shot', `url(${mediaShot})`)
      const frag = document.createDocumentFragment()
      for (let cxi = 0; cxi < cols; cxi++) {
        for (let cyi = 0; cyi < rows; cyi++) {
          const size = Math.max(1.4, cell * (0.55 + Math.random() * 0.4))
          const gx = cxi * cw + (cw - size) / 2 + (Math.random() - 0.5) * 1.4
          const gy = cyi * ch + (ch - size) / 2 + (Math.random() - 0.5) * 1.4
          const grain = document.createElement('div')
          // Песчинка над картинкой несёт свой кусочек кадра, за её пределами (подпись,
          // цитата) — обычный цвет пузыря.
          const overMedia =
            mediaShot !== null && gx + size > mx && gx < mx + mw && gy + size > my && gy < my + mh
          const fill = overMedia
            ? `background-image:var(--ms-grain-shot);background-size:${mw}px ${mh}px;` +
              `background-position:${-(gx - mx)}px ${-(gy - my)}px;`
            : `background:${grainColor};`
          grain.style.cssText =
            `position:absolute;left:${gx}px;top:${gy}px;width:${size}px;height:${size}px;opacity:0;` +
            fill +
            `border-radius:1px;` +
            `filter:brightness(${(0.82 + Math.random() * 0.4).toFixed(2)});will-change:transform,opacity;`
          frag.appendChild(grain)
          // Момент осыпания столбца привязан к проходу кромки — слева направо.
          const delay = (cxi / cols) * spread + Math.random() * 55
          const dx = 6 + (Math.random() - 0.5) * 38
          const dy = -8 - Math.random() * 36
          const rot = (Math.random() - 0.5) * 60
          animations.push(
            grain.animate(
              [
                { transform: 'translate(0,0) rotate(0deg)', opacity: 0, offset: 0 },
                { transform: 'translate(0,0) rotate(0deg)', opacity: 1, offset: 0.16 },
                { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg)`, opacity: 0, offset: 1 },
              ],
              { duration: DELETE_ANIMATION_MS * 0.5, delay, easing: 'cubic-bezier(0.2, 0.5, 0.3, 1)', fill: 'both' }
            )
          )
        }
      }
      overlay.appendChild(frag)
    }
    deletionAnimationsRef.current.set(id, animations)
  }

  // Удаляем строку только после завершения CSS-анимации. Сам класс ставится React-состоянием
  // сразу после подтверждения, поэтому socket/API не могут «съесть» DOM до старта анимации.
  function clearMessageDeletion(id: string) {
    const timer = deletionTimersRef.current.get(id)
    if (timer !== undefined) window.clearTimeout(timer)
    deletionTimersRef.current.delete(id)
    fadingRef.current.delete(id)
    deletingMessageIdsRef.current.delete(id)
    const snapshot = deletionSnapshotsRef.current.get(id)
    deletionSnapshotsRef.current.delete(id)
    cancelMessageDeletionAnimation(id)
    const restoreRow = findMessageRow(id)
    restoreRow?.classList.remove('ms-deleting')
    // Откат распада: убираем оверлей-осколки и возвращаем видимость пузыря.
    restoreRow?.querySelector<HTMLElement>('.ms-shatter-overlay')?.remove()
    const restoreBubble = restoreRow?.querySelector<HTMLElement>('.ms-bubble')
    if (restoreBubble) restoreBubble.style.visibility = ''
    setDeletingMessageIds((prev) => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
    // Если удаление не подтвердилось, откатываем возможную deletedAt-версию,
    // которую успел положить в state реконнект или история.
    if (snapshot && !snapshot.deletedAt) {
      setMessages((prev) => prev.map((message) => (message.id === id && message.deletedAt ? snapshot : message)))
    }
  }

  function fadeOutMessage(id: string) {
    if (fadingRef.current.has(id)) return
    const snapshot = messageStateRef.current.find((message) => message.id === id)
    if (snapshot && !snapshot.deletedAt) deletionSnapshotsRef.current.set(id, snapshot)
    fadingRef.current.add(id)
    deletingMessageIdsRef.current.add(id)
    // Не ждём React commit: это закрывает окно между подтверждением удаления и первым
    // рендером, особенно заметное у уже загруженной старой переписки.
    const row = findMessageRow(id)
    row?.classList.add('ms-deleting')
    playMessageDeletionAnimation(id, row)
    setDeletingMessageIds((prev) => {
      if (prev.has(id)) return prev
      return new Set(prev).add(id)
    })

    const timer = window.setTimeout(() => {
      deletionTimersRef.current.delete(id)
      fadingRef.current.delete(id)
      deletingMessageIdsRef.current.delete(id)
      deletionSnapshotsRef.current.delete(id)
      deletionAnimationsRef.current.delete(id)
      setDeletingMessageIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setMessages((prev) => prev.filter((m) => m.id !== id))
    }, DELETE_ANIMATION_MS) // CSS/WAAPI-анимация + последний кадр
    deletionTimersRef.current.set(id, timer)
  }

  function removeDmMessage(m: DMMessage) {
    if (m.deletedAt) return
    requestDelete([m.id])
  }

  // Спросить «удалить у меня / у обоих» для набора сообщений.
  function requestDelete(ids: string[]) {
    const valid = ids.filter((id) => !fadingRef.current.has(id) && !hiddenIds.has(id))
    if (valid.length === 0) return
    setDeleteForAll(false)
    setDeleteDialog(valid)
  }
  // Удалить у обоих (только свои — сервер иначе не даст): tombstone + рассылка.
  async function deleteForBoth(m: DMMessage) {
    fadeOutMessage(m.id)
    try {
      await deleteDm(peer, m.id)
      setPinnedMsgs((prev) => prev.filter((item) => item.id !== m.id))
      if (editingMessage?.id === m.id) finishEditing()
      if (replyTo?.id === m.id) setReplyTo(null)
    } catch {
      clearMessageDeletion(m.id)
    }
  }
  async function confirmDelete(both: boolean) {
    const ids = deleteDialog ?? []
    setDeleteDialog(null)
    exitSelect()
    for (const id of ids) {
      const m = messageStateRef.current.find((x) => x.id === id)
      if (!m || m.deletedAt) continue
      // «У обоих» доступно только для своих; чужие в этом же наборе прячем у себя.
      if (both && m.senderId === meId) await deleteForBoth(m)
      else hideForMe(id)
    }
  }

  // --- Режим выделения сообщений ---
  function toggleSelect(id: string) {
    setSelectMode(true)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      if (next.size === 0) setSelectMode(false)
      return next
    })
  }
  function exitSelect() {
    setSelectMode(false)
    setSelectedIds(new Set())
    setForwardOpen(false)
  }
  // Выбранные сообщения в порядке ленты (пропускаем удаляемые/удалённые).
  function selectedMessages(): DMMessage[] {
    return messages.filter((m) => selectedIds.has(m.id) && !m.deletedAt)
  }
  async function copySelected() {
    const text = selectedMessages()
      .map((m) => m.content)
      .filter(Boolean)
      .join('\n')
    if (text) await copyText(text)
    exitSelect()
  }
  function deleteSelected() {
    requestDelete(selectedMessages().map((m) => m.id))
  }
  async function forwardSelectedTo(target: PersonUser) {
    const msgs = selectedMessages().filter((m) => m.content.trim())
    exitSelect()
    for (const m of msgs) {
      try {
        // Пересылка не меняет режим приватности: secret остаётся secret, а старое
        // E2EE-сообщение main не превращается в облачный текст.
        const forward = dmForwardOptions(m, thread)
        await sendDm(target, m.content, undefined, undefined, undefined, undefined, forward.thread, forward.forceEncrypted)
      } catch {
        /* пропускаем неотправленное; остальные уходят */
      }
    }
  }

  async function toggleDmReaction(m: DMMessage, emoji: string) {
    setMenuFor(null)
    if (!socket?.connected) {
      notifyDialog('Нет соединения с сервером')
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
      notifyDialog(error instanceof Error ? error.message : 'Не удалось изменить реакцию')
    }
  }

  function submit() {
    if (keyChangeBlocksSend) return
    if (recording || circleRecording) return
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
    // Отправка не должна закрывать клавиатуру на телефоне (см. composerFocus).
    refocusComposer(textareaRef.current)
  }
  function send(e: FormEvent) {
    e.preventDefault()
    void submit()
  }
  // Выбор гифки/стикера отправляет его сразу отдельным сообщением (как в Discord):
  // в тексте уезжает только URL, получатели рендерят его инлайн-анимацией.
  function sendGif(url: string) {
    if (keyChangeBlocksSend) return
    if (editingMessage) return
    setPickerTab(null)
    void enqueueDm(url, undefined, undefined, replyTo)
    setReplyTo(null)
  }
  async function removeFriendAndLeave() {
    setMoreOpen(false)
    if (!(await confirmRemoveFriend(nameOf(peer)))) return
    await removeFriend(userId)
    void nav('/messages')
  }
  async function clearConversation() {
    setMoreOpen(false)
    if (!(await confirmClearConversation(nameOf(peer), thread === 'secret'))) return
    try {
      await deleteDmConversation(userId, thread)
      void nav('/messages')
    } catch (error) {
      notifyDialog(error instanceof Error ? error.message : 'Не удалось удалить переписку')
    }
  }
  async function reportUser() {
    setMoreOpen(false)
    const reason = await promptDialog({
      title: `Пожаловаться на ${nameOf(peer)}?`,
      message: 'Опишите причину (необязательно).',
      label: 'Причина',
      confirmLabel: 'Отправить'
    })
    if (reason === null) return // отмена
    try {
      await api.report('user', userId, reason || '', token)
      notifyDialog('Жалоба отправлена — модераторы её рассмотрят.')
    } catch {
      notifyDialog('Не удалось отправить жалобу')
    }
  }
  async function blockAndLeave() {
    setMoreOpen(false)
    if (!(await confirmBlockUser(nameOf(peer)))) return
    try {
      await api.blockUser(userId, token)
      void nav('/messages')
    } catch {
      notifyDialog('Не удалось заблокировать пользователя')
    }
  }
  async function togglePin(m: DMMessage) {
    try {
      const r = await api.togglePinDm(m.id, token)
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, pinned: r.pinned } : x)))
      const d = await api.getPinnedDms(userId, token, thread)
      setPinnedMsgs(await decryptList<DMMessage>(userId, d.messages || [], thread))
    } catch {
      /* игнор */
    }
  }
  // Прокрутка к закреплённому сообщению или исходнику ответа. Если оно старше
  // загруженной истории, страницы будут догружаться до нужного id.
  const revealMessage = useCallback((id: string): boolean => {
    // Сообщение может быть в памяти, но скрыто окном истории: сдвигаем окно к нему
    // и возвращаемся сюда после рендера (эффект ниже слушает windowStart).
    const index = messages.findIndex((message) => message.id === id)
    if (index < 0) return false
    if (index < windowStart || index >= windowEnd) {
      setWindowStart(windowStartForIndex(index, messages.length))
      return false
    }
    const el = document.querySelector(`[data-mid="${id}"]`)
    if (!el) return false
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.add('ms-row-flash')
    setTimeout(() => el.classList.remove('ms-row-flash'), 1600)
    return true
  }, [messages, windowStart, windowEnd])
  function scrollToMessage(id: string) {
    const clearingSearch = !!searchQuery
    setSearchQuery('')
    if (revealMessage(id)) return
    pendingScrollIdRef.current = id
    if (clearingSearch) return
    // Сообщение уже загружено — просто ждём, пока окно его отрисует; страницу
    // с сервера тянем только если его действительно нет в памяти.
    if (messages.some((message) => message.id === id)) return
    if (hasMore && !loadingOlderRef.current) void loadOlderMessages()
    else if (!hasMore) pendingScrollIdRef.current = null
  }
  useEffect(() => {
    const id = pendingScrollIdRef.current
    if (!id) return
    const frame = requestAnimationFrame(() => {
      if (revealMessage(id)) {
        pendingScrollIdRef.current = null
      } else if (messages.some((message) => message.id === id)) {
        // Окно уже сдвинуто, ждём следующего рендера.
      } else if (hasMore && !loadingOlder && !historyError) {
        void loadOlderMessages()
      } else if (!hasMore) {
        pendingScrollIdRef.current = null
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [messages, hasMore, loadingOlder, historyError, searchQuery, loadOlderMessages, windowStart, revealMessage])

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
      // Секретный поток — только шифротекст: файл шифруется одноразовым ключом ДО
      // загрузки, сервер видит только шифроблоб. Условия на «статус active» здесь
      // намеренно НЕТ: статус мог ещё не догрузиться или поменяться во время загрузки,
      // и тогда файл уехал бы на сервер открытым текстом при отклонённом сообщении.
      // Ключа нет — encryptFile упадёт, и до загрузки дело не дойдёт (fail-closed).
      if (thread === 'secret') {
        const { blob, keyB64 } = await encryptFile(prepared)
        const attachment = await api.uploadFile(new File([blob], prepared.name, { type: prepared.type }), token)
        return { attachment, fileKey: keyB64, previewUrl }
      }
      // Обычный поток — облачный: вложения живут на сервере как у групп и сообществ,
      // зато их можно показывать превью.
      const attachment = await api.uploadFile(prepared, token)
      return { attachment, fileKey: null, previewUrl }
    } catch (error) {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      throw error
    }
  }

  async function uploadAttachments(files: File[]) {
    if (uploading || files.length === 0) return
    // В секретном чате без ключа вложение не загружаем вовсе: файл на сервере
    // открытым текстом не отозвать, поэтому отказываем до выбора «загрузить».
    if (thread === 'secret' && threadE2eStatus !== 'active') {
      setUploadError('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования.')
      return
    }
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

  // --- Голосовые сообщения ---
  function recMime(): string {
    const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    for (const c of cands) if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(c)) return c
    return ''
  }
  function stopRecTracks() {
    if (circleCaptureRef.current) circleCaptureRef.current.dispose()
    else recStreamRef.current?.getTracks().forEach((t) => t.stop())
    circleCaptureRef.current = null
    circleSwitchingRef.current = false
    setCircleCameraSwitching(false)
    recStreamRef.current = null
    mediaRecorderRef.current = null
    clearInterval(recTimerRef.current)
    setRecording(false)
    setCircleRecording(false)
  }
  async function startRecording(signal?: AbortSignal): Promise<boolean> {
    if (recStartingRef.current || mediaRecorderRef.current || signal?.aborted) return false
    const revision = ++recCaptureRevisionRef.current
    recStartingRef.current = true
    recModeRef.current = 'voice'
    setUploadError('')
    let stream: MediaStream | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (signal?.aborted || revision !== recCaptureRevisionRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return false
      }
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
      setPickerTab(null)
      setRecording(true)
      setRecordSeconds(0)
      let sec = 0
      recTimerRef.current = setInterval(() => {
        sec += 1
        setRecordSeconds(sec)
        if (sec >= 300) sendRecording() // мягкий предел ~5 мин (и так есть лимит 10 МБ)
      }, 1000)
      return true
    } catch {
      stream?.getTracks().forEach((track) => track.stop())
      if (!signal?.aborted && revision === recCaptureRevisionRef.current) {
        stopRecTracks()
        setUploadError('Нет доступа к микрофону')
      }
      return false
    } finally {
      if (revision === recCaptureRevisionRef.current) recStartingRef.current = false
    }
  }
  function cancelRecording() {
    const recorder = mediaRecorderRef.current
    if (recorder?.state === 'inactive') return
    recCaptureRevisionRef.current += 1
    recStartingRef.current = false
    recCancelRef.current = true
    if (recorder) recorder.stop() // → onRecordStop / onCircleStop (отбросит)
    else stopRecTracks()
  }
  function sendRecording() {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state === 'inactive') return
    recCancelRef.current = false
    recorder.stop() // → onRecordStop / onCircleStop (загрузит и отправит)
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
      // В секретном потоке — всегда шифруем; если ключа нет, отказываем ДО загрузки,
      // чтобы запись не легла на сервер открытым аудио.
      if (thread === 'secret' && threadE2eStatus !== 'active') {
        setUploadError('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования.')
        return
      }
      if (thread === 'secret') {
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
  // --- Видеосообщения-«кружки» ---
  function circleMime(): string {
    const cands = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']
    for (const c of cands) if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(c)) return c
    return ''
  }
  async function startCircleRecording(signal?: AbortSignal): Promise<boolean> {
    if (recStartingRef.current || mediaRecorderRef.current || signal?.aborted) return false
    const revision = ++recCaptureRevisionRef.current
    recStartingRef.current = true
    recModeRef.current = 'circle'
    setUploadError('')
    let stream: MediaStream | null = null
    let capture: CircleCapture | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
        audio: true,
      })
      if (signal?.aborted || revision !== recCaptureRevisionRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return false
      }
      capture = await createCircleCapture(stream, signal, isMobile)
      if (signal?.aborted || revision !== recCaptureRevisionRef.current) {
        capture.dispose()
        return false
      }
      circleCaptureRef.current = capture
      recStreamRef.current = capture.stream
      setCircleCameraFacing(capture.facingMode)
      const mime = circleMime()
      const mr = new MediaRecorder(capture.stream, mime ? { mimeType: mime } : undefined)
      recChunksRef.current = []
      recCancelRef.current = false
      mr.ondataavailable = (e) => {
        if (e.data && e.data.size) recChunksRef.current.push(e.data)
      }
      mr.onstop = onCircleStop
      mediaRecorderRef.current = mr
      mr.start()
      setPickerTab(null)
      setCircleRecording(true) // превью с камеры привяжет эффект ниже (ref к этому моменту ещё не смонтирован)
      setRecordSeconds(0)
      let sec = 0
      recTimerRef.current = setInterval(() => {
        sec += 1
        setRecordSeconds(sec)
        if (sec >= 60) sendRecording() // кружки короткие — мягкий предел 60 с
      }, 1000)
      return true
    } catch (err) {
      if (capture) capture.dispose()
      else stream?.getTracks().forEach((track) => track.stop())
      if (signal?.aborted || revision !== recCaptureRevisionRef.current) return false
      stopRecTracks()
      const name = err instanceof DOMException ? err.name : ''
      setUploadError(
        name === 'NotAllowedError'
          ? 'Доступ к камере запрещён — разрешите его в настройках браузера'
          : name === 'NotFoundError'
            ? 'Камера не найдена'
            : name === 'NotReadableError'
              ? 'Камера занята другим приложением'
              : 'Не удалось включить камеру',
      )
      return false
    } finally {
      if (revision === recCaptureRevisionRef.current) recStartingRef.current = false
    }
  }
  async function switchCircleCamera() {
    const capture = circleCaptureRef.current
    if (!capture?.canSwitchCamera || circleSwitchingRef.current) return
    circleSwitchingRef.current = true
    setCircleCameraSwitching(true)
    setUploadError('')
    try {
      const facingMode = await capture.switchCamera()
      if (circleCaptureRef.current === capture) setCircleCameraFacing(facingMode)
    } catch (cause) {
      if (circleCaptureRef.current !== capture) return
      if (cause instanceof CircleCameraSwitchError && !cause.recovered) {
        cancelRecording()
        setUploadError('Не удалось переключить камеру. Запись отменена — попробуйте ещё раз.')
      } else {
        setUploadError('Не удалось переключить камеру — запись продолжается с прежней камерой')
      }
    } finally {
      if (circleCaptureRef.current === capture) {
        circleSwitchingRef.current = false
        setCircleCameraSwitching(false)
      }
    }
  }
  async function onCircleStop() {
    const mime = mediaRecorderRef.current?.mimeType || 'video/webm'
    const cancelled = recCancelRef.current
    const chunks = recChunksRef.current
    recChunksRef.current = []
    if (circlePreviewRef.current) circlePreviewRef.current.srcObject = null
    stopRecTracks()
    if (cancelled || chunks.length === 0) return
    const blob = new Blob(chunks, { type: mime })
    const ext = mime.includes('mp4') ? 'mp4' : 'webm'
    const file = new File([blob], `${VIDEO_CIRCLE_NAME}.${ext}`, { type: mime.split(';')[0] })
    setCircleSending(true)
    try {
      let res: Attachment
      let fileKey: string | undefined
      // Как и у голосового: без ключа кружок не грузим открытым, отказываем сразу.
      if (thread === 'secret' && threadE2eStatus !== 'active') {
        setUploadError('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования.')
        return
      }
      if (thread === 'secret') {
        const enc = await encryptFile(file)
        res = await api.uploadFile(new File([enc.blob], file.name, { type: file.type }), token)
        fileKey = enc.keyB64
      } else {
        res = await api.uploadFile(file, token)
      }
      const selectedReply = replyTo
      setReplyTo(null)
      await enqueueDm('', res, undefined, selectedReply, fileKey) // отправляем как видеосообщение (video-вложение)
    } catch {
      setUploadError('Не удалось отправить видеосообщение')
    } finally {
      setCircleSending(false)
    }
  }
  function fmtRec(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }
  const canSubmitMessage = editingMessage
    ? !!text.trim() && text.trim() !== editingMessage.content.trim()
    : !!text.trim() || pendingFiles.length > 0
  const mobileRecording = isMobile && (recording || circleRecording)
  const recordGesture = useHoldToRecord({
    enabled: isMobile,
    recording: recording || circleRecording,
    scopeKey: userId,
    cancelTargetRef: recordCancelRef,
    onStart: (signal) => recordMode === 'mic' ? startRecording(signal) : startCircleRecording(signal),
    onSend: sendRecording,
    onCancel: cancelRecording,
    onToggle: () => setRecordMode((mode) => mode === 'mic' ? 'video' : 'mic'),
  })
  // Остановить запись/освободить микрофон при уходе со страницы
  useEffect(() => {
    return () => {
      recCaptureRevisionRef.current += 1
      recStartingRef.current = false
      const recorder = mediaRecorderRef.current
      mediaRecorderRef.current = null
      if (recorder) {
        recorder.onstop = null
        recorder.ondataavailable = null
        if (recorder.state !== 'inactive') recorder.stop()
      }
      if (circleCaptureRef.current) circleCaptureRef.current.dispose()
      else recStreamRef.current?.getTracks().forEach((t) => t.stop())
      circleCaptureRef.current = null
      circleSwitchingRef.current = false
      setCircleCameraSwitching(false)
      recStreamRef.current = null
      clearInterval(recTimerRef.current)
      setRecording(false)
      setCircleRecording(false)
    }
  }, [userId])

  // Живое превью «кружка»: элемент <video> существует только пока идёт запись, поэтому
  // поток камеры привязываем здесь — после того как React смонтировал его и ref заполнен.
  useEffect(() => {
    if (!circleRecording) return
    const v = circlePreviewRef.current
    const stream = recStreamRef.current
    if (!v || !stream) return
    v.srcObject = stream
    void v.play().catch(() => {})
    return () => {
      v.srcObject = null
    }
  }, [circleRecording])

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
    const requestedThread = thread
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
            const page = await api.getDmMessages(requestedUserId, token, cursor, 100, requestedThread)
            const decrypted = await decryptList<DMMessage>(requestedUserId, page.messages || [], requestedThread)
            const older = withDeliveryFromRead(decrypted, meId, page.peerReadAt ?? null)
            olderMessages = [...older, ...olderMessages]
            totalScanned += older.length
            if (!cancelled && searchRunRef.current === runId) setSearchScanned(totalScanned)

            more = !!page.hasMore
            cursor = page.nextCursor || null
            if (older.length === 0) break
          }

          if (cancelled || searchRunRef.current !== runId || activeUserIdRef.current !== requestedUserId || activeThreadRef.current !== requestedThread) return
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
  }, [searchOpen, sq, userId, thread, token, historyLoading, hasMore, nextCursor, meId, searchRetryKey])

  async function loadAllMedia(): Promise<ChatMediaItem[]> {
    const media: DMMessage[] = []
    let cursor: string | null = null
    let more = true

    while (more) {
      const page = await api.getDmMessages(userId, token, cursor || undefined, 100, thread)
      const decrypted = await decryptList<DMMessage>(userId, page.messages || [], thread)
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
  const membersMap = useMemo(() => {
    const map = new Map<string, { username: string; displayName?: string | null }>()
    if (user) map.set(user.id, { username: user.username, displayName: user.displayName })
    friends.forEach((f) => {
      map.set(f.id, { username: f.username, displayName: f.displayName })
    })
    // Справочник диалогов заменяет прежний перебор conversations и не меняется
    // от каждого нового сообщения.
    Object.values(knownUsers.users).forEach((u) => {
      map.set(u.id, { username: u.username, displayName: u.displayName })
    })
    messages.forEach((m) => {
      if (m.sender) {
        map.set(m.sender.id, { username: m.sender.username, displayName: m.sender.displayName })
      }
      if (m.replyTo?.sender) {
        map.set(m.replyTo.sender.id, { username: m.replyTo.sender.username, displayName: m.replyTo.sender.displayName })
      }
    })
    return map
  }, [user, friends, knownUsers.users, messages])

  const items: ReactNode[] = []
  let lastDay = ''
  for (const stateMessage of visibleMessages) {
    const isDeleting = deletingMessageIds.has(stateMessage.id) || deletingMessageIdsRef.current.has(stateMessage.id)
    const m = isDeleting ? deletionSnapshotsRef.current.get(stateMessage.id) ?? stateMessage : stateMessage
    const isDeleted = Boolean(stateMessage.deletedAt) && !isDeleting
    // Уже удалённые сообщения из истории пропускаем. Сообщение, для которого сейчас идёт
    // удаление, оставляем на месте: класс ms-deleting успевает проиграть CSS-анимацию.
    if (isDeleted) continue
    // Скрытые «только у меня» не показываем (но во время их анимации удаления — оставляем).
    if (hiddenIds.has(stateMessage.id) && !isDeleting) continue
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
    const invite = isDeleted || sq ? null : findInviteInText(m.content)
    // Кружок без текста, ответа и приглашения — вообще без пузыря: только сам круг,
    // прямоугольная обводка вокруг него не нужна (у круга своя, кольцевая).
    const circleOnly =
      !isDeleted && !m.replyTo && !m.content && !invite && isVideoCircle(m.attachmentName, m.attachmentType || '')

    // Пропущенный звонок — не сообщение, а отметка о событии: без пузыря, аватарки и
    // действий (отвечать, реагировать и закреплять тут нечего). Зато с кнопкой
    // «Перезвонить» — за ней сюда и приходят.
    if (m.kind === 'missed_call') {
      items.push(
        <div className={cx('ms-system', isDeleting && 'ms-deleting')} key={m.id} data-mid={m.id}>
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

    // Время и состояние доставки — в одной коробке. Обычно она «прозрачная»
    // (display: contents), и оба значка ведут себя как раньше; а там, где подпись
    // кладётся плашкой поверх снимка, коробка становится самой плашкой — тогда
    // время и галочка стоят в строке и наложиться друг на друга не могут.
    const meta = (
      <span className="ms-meta">
        <span
          className="ms-time ms-time-select"
          title="Выбрать сообщение"
          onClick={(e) => {
            e.stopPropagation()
            if (!isDeleting) toggleSelect(m.id)
          }}
        >
          {formatTime(m.createdAt)}
        </span>
        {own &&
          (m.delivery === 'error' ? (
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
          ))}
      </span>
    )
    // Реакции живут ВНУТРИ пузыря: под текстом, слева, а время уходит вправо от них.
    // Отдельной пилюлей под пузырём они читались как ещё одно сообщение — и визуально
    // отрывались от того, на что поставлены.
    const reactions = !isDeleted && m.reactions?.length ? m.reactions : undefined

    items.push(
      <div
        className={cx(
          'ms-row',
          own && 'own',
          isDeleting && 'ms-deleting',
          m.pinned && 'pinned',
          selectMode && 'selecting',
          selectedIds.has(m.id) && 'selected',
        )}
        // Ключ стабилен по clientId: пузырь не пересоздаётся при доставке, и анимация
        // «вылета из кнопки» (см. useLayoutEffect) не обрывается.
        key={m.clientId || m.id}
        data-mid={m.id}
        onClick={
          selectMode && !isDeleting
            ? () => {
                if (swallowClickRef.current) {
                  swallowClickRef.current = false
                  return
                }
                toggleSelect(m.id)
              }
            : undefined
        }
        onTouchEnd={
          isMobile && !selectMode && !isDeleting
            ? (e) => {
                const touch = e.changedTouches[0]
                if (!touch) return
                if (m.deletedAt || m.delivery === 'sending' || m.delivery === 'error') return
                if ((e.target as HTMLElement).closest('a, button, video, audio')) return
                const now = Date.now()
                const last = lastTapRef.current
                if (
                  last &&
                  last.id === m.id &&
                  now - last.t < 300 &&
                  Math.abs(touch.clientX - last.x) < 24 &&
                  Math.abs(touch.clientY - last.y) < 24
                ) {
                  // Двойной тап → выделяем сообщение (входим в режим выбора).
                  e.preventDefault()
                  window.getSelection()?.removeAllRanges()
                  lastTapRef.current = null
                  swallowClickRef.current = true // гасим следующий click, чтобы не снял выбор
                  window.setTimeout(() => (swallowClickRef.current = false), 400)
                  toggleSelect(m.id)
                } else {
                  lastTapRef.current = { t: now, x: touch.clientX, y: touch.clientY, id: m.id }
                }
              }
            : undefined
        }
      >
        {own && !isDeleted && m.delivery !== 'sending' && m.delivery !== 'error' && (
          <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => openMessageMenuFromButton(event, m)}>⋯</button>
        )}
        <div className="ms-message">
          {copyAction?.messageId === m.id && (
            <button
              type="button"
              className="ms-copy-action"
              onClick={() => void runCopyAction()}
            >
              <Icon name="copy" size={14} />
              {copyAction.label}
            </button>
          )}
          <div className="ms-bubble-stage">
            <div
              className={cx(
                'ms-bubble',
                isDeleted && 'deleted',
                // Одна гифка/стикер без ответа и вложений — без пузыря (media-only)
                !isDeleted && !m.attachmentUrl && !m.replyTo && !!m.content && isGifOnly(m.content) && 'media-only',
                // Стикер компактнее гифки — пузырь не растягивается на мобильную ширину
                !isDeleted && !m.attachmentUrl && !m.replyTo && !!m.content && isStickerOnly(m.content) && 'sticker-only',
                // Сообщение из одних эмодзи — тоже без фиолетового пузыря, только крупные эмодзи
                !isDeleted && !m.attachmentUrl && !m.replyTo && !!m.content && isEmojiOnly(m.content) && 'emoji-only',
                // Картинка/видео и карточка приглашения — от пузыря только тонкий контур
                !isDeleted && !circleOnly && (!!invite || isVisualAttachment(m)) && 'slim',
                // Кружок — совсем без пузыря и рамки
                circleOnly && 'circle'
              )}
              onMouseUp={(event) => showCopyAction(event, m)}
              onDoubleClick={(event) => replyOnDoubleClick(event, m)}
              onContextMenu={(event) => openMessageMenu(event, m)}
            >
          {!isDeleted && m.replyTo && (
            <ReplyQuote
              name={nameOf(m.replyTo.sender)}
              preview={replyPreviewText(m.replyTo)}
              onClick={() => scrollToMessage(m.replyTo!.id)}
            />
          )}
          {isDeleted ? (
            <span className="ms-deleted-text">Сообщение удалено</span>
          ) : (
            <>
              {invite ? (
                // Приглашение показываем карточкой, а саму ссылку из текста убираем:
                // длинный /#/join/КОД в переписке не читают, по нему щёлкают вслепую.
                <>
                  {invite.text && <span data-i18n-skip>{renderContent(invite.text, membersMap, undefined, undefined, undefined, thread === 'main' ? token : undefined)}</span>}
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
                    render={(value) => renderContent(value, membersMap, undefined, undefined, undefined, thread === 'main' && !m.encrypted ? token : undefined)}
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
          {m.editedAt && !isDeleted && <span className="ms-edited">изменено</span>}
          {reactions ? (
            <div className="ms-bubble-foot">
              <MessageReactions reactions={reactions} onToggle={(emoji) => void toggleDmReaction(m, emoji)} />
              {meta}
            </div>
          ) : (
            meta
          )}
            </div>
            {/* При удалении сам пузырь дробится на кусочки-клоны и разлетается — их строит
                playMessageDeletionAnimation в JS (оверлей поверх пузыря). Декоративных
                частиц в разметке нет. */}
          </div>
        </div>
        {!own && !isDeleted && m.delivery !== 'sending' && m.delivery !== 'error' && (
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
        token={thread === 'main' ? token : undefined}
      />
    </div>
  )
  const sidebar = isMobile ? undefined : <MessagesSidebar />

  return (
    <>
      <PageShell
        sidebar={sidebar}
        right={isMobile ? undefined : right}
        rightOpen={isMobile ? undefined : desktopInfoOpen}
        onRightOpenChange={setDesktopInfoOpen}
        className="ms-dlg-shell ms-info-drawer"
        centerClassName="ms-center"
      >
        <ChatFileDropZone
          className="ms-dlg chat-enter"
          disabled={uploading || !!editingMessage}
          onFiles={(files) => void uploadAttachments(files)}
          key={userId}
        >
        <div className={cx('ms-dlg-head', thread === 'secret' && 'is-secret')}>
          {selectMode && (
            <div className="ms-sel-bar">
              <button type="button" className="ms-sel-x" onClick={exitSelect} aria-label="Отмена">
                <Icon name="close" size={20} />
              </button>
              <span className="ms-sel-count">Выбрано: {selectedIds.size}</span>
              <div className="ms-sel-actions">
                <button type="button" onClick={() => void copySelected()} disabled={selectedIds.size === 0} title="Копировать">
                  <Icon name="copy" size={18} />
                </button>
                <button type="button" onClick={() => setForwardOpen(true)} disabled={selectedIds.size === 0} title="Переслать">
                  <Icon name="send" size={18} />
                </button>
                <button type="button" className="danger" onClick={() => void deleteSelected()} disabled={selectedIds.size === 0} title="Удалить">
                  <Icon name="trash" size={18} />
                </button>
              </div>
            </div>
          )}
          {isMobile && (
            <button className="ms-back" onClick={() => nav('/messages')} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
          )}
          <button
            type="button"
            className="ms-peer-avatar-btn"
            aria-label={desktopInfoOpen ? `Скрыть профиль ${nameOf(peer)}` : `Открыть профиль ${nameOf(peer)}`}
            onClick={() => (isMobile ? setInfoOpen(true) : setDesktopInfoOpen((v) => !v))}
          >
            <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={40} online={isOnline} />
          </button>
          <div
            className="ms-dlg-meta"
            onClick={isMobile ? () => setInfoOpen(true) : () => setDesktopInfoOpen((v) => !v)}
            style={{ cursor: 'pointer' }}
          >
            <div className="ms-dlg-name">
              {nameOf(peer)}
              {thread === 'secret' && (
                <span className="ms-secret-badge" title="Секретный чат: сквозное шифрование, превью ссылок отключены">
                  <Icon name="lock" size={11} /> секретный
                </span>
              )}
            </div>
            <div className={cx('ms-dlg-status', isOnline && 'online')}>
              {isOnline ? statusOf(userId) || 'в сети' : lastSeenLabel(userId, peer.lastSeenAt)}
            </div>
          </div>
          <div className="ms-dlg-actions">
            {thread === 'secret' && threadE2eStatus === 'active' && (
              <button
                type="button"
                className={cx('ms-e2e', 'active', e2eVerified && 'verified')}
                title={
                  e2eVerified
                    ? 'Секретный чат: сквозное шифрование активно, код безопасности сверен. Нажмите, чтобы посмотреть его снова'
                    : 'Секретный чат: текст шифруется на устройстве. Ключ собеседника приходит с сервера: нажмите, чтобы сверить код безопасности'
                }
                onClick={() => setVerifyOpen(true)}
              >
                <Icon name="lock" size={16} />
              </button>
            )}
            <button
              type="button"
              className={cx('ms-icon-btn', 'ms-secret-toggle', thread === 'secret' && 'active')}
              title={thread === 'secret' ? 'Вернуться в обычный чат' : 'Открыть секретный чат'}
              aria-label={thread === 'secret' ? 'Вернуться в обычный чат' : 'Открыть секретный чат'}
              onClick={() => nav(thread === 'secret' ? `/messages/${userId}` : `/messages/${userId}?thread=secret`)}
            >
              <Icon name="lock" size={22} />
            </button>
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
              <Icon name="search" size={20} />
            </button>
            {isFriend && (
              <button className="ms-icon-btn ms-action-call" title="Позвонить" onClick={() => voice.startCall(peer)}>
                <Icon name="phone" size={20} />
              </button>
            )}
            <div className="ms-more-wrap">
              <button
                ref={setMoreAnchor}
                className={cx('ms-icon-btn', 'ms-action-more', moreOpen && 'active')}
                title="Ещё"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((o) => !o)}
              >
                <Icon name="dots" size={20} />
              </button>
              {moreOpen && (
                <Popover open={moreOpen} anchor={moreAnchor} onClose={() => setMoreOpen(false)} align="end" className="bare">
                  <div className="ms-header-menu" role="menu" aria-label="Действия с пользователем">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMoreOpen(false)
                        void nav(thread === 'secret' ? `/messages/${userId}` : `/messages/${userId}?thread=secret`)
                      }}
                    >
                      <Icon name={thread === 'secret' ? 'chat' : 'lock'} size={16} />{' '}
                      {thread === 'secret' ? 'Обычный чат' : 'Секретный чат'}
                    </button>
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
                </Popover>
              )}
            </div>
          </div>
        </div>

        {thread === 'secret' && (
          <div className="ms-secret-note">
            <Icon name="lock" size={14} />
            <strong>Секретный чат</strong>
            <span>Сквозное шифрование на устройствах. Превью ссылок и текст уведомлений отключены.</span>
          </div>
        )}

        {isFriend && <CallJoinBanner peerId={peer.id} />}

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
                  {threadE2eStatus === 'active' && <span><Icon name="lock" size={12} /> поиск выполнен локально</span>}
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
          <div className="ms-msgs" ref={msgsRef} onScroll={onMsgsScroll} role="log" aria-live="polite" aria-relevant="additions">
            {windowStart > 0 && (
              <div className="ms-history-more">
                <button type="button" onClick={showEarlier}>
                  Показать более ранние ({windowStart})
                </button>
              </div>
            )}
            {historyLoading && (
              <div className="ms-history-state" role="status" aria-label="Загрузка переписки" style={{ display: 'grid', gap: 12 }}>
                <Skeleton width="45%" height={34} radius={12} />
                <Skeleton width="60%" height={34} radius={12} />
                <Skeleton width="35%" height={34} radius={12} />
              </div>
            )}
            {loadingOlder && (
              <div className="ms-history-state" role="status">Загрузка старых сообщений…</div>
            )}
            {historyError && <div className="ms-history-state error">{historyError}</div>}
            {!historyLoading && messages.length === 0 && !historyError && (
              <div className="ms-empty">
                {thread === 'secret'
                  ? threadE2eStatus === 'active'
                    ? 'Секретный чат готов. Сообщения шифруются на устройствах, превью ссылок отключены.'
                    : 'Секретный чат недоступен: у собеседника нет ключа сквозного шифрования.'
                  : `Начните переписку с ${nameOf(peer)} 👋`}
              </div>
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

        {thread === 'secret' && threadE2eStatus !== 'active' && (
          <div className="ms-secret-setup">
            <Icon name="lock" size={16} />
            <div className="ms-secret-setup-text">
              <strong>
                {secretStatus === 'peer-not-ready'
                  ? 'У собеседника нет ключа секретных чатов'
                  : secretStatus === 'no-local-key'
                    ? 'Ключ секретных чатов не открыт на этом устройстве'
                    : 'Секретный чат ещё не настроен'}
              </strong>
              <span>
                {secretStatus === 'peer-not-ready'
                  ? `${nameOf(peer)} должен открыть секретный чат и создать ключ. После этого переписка станет доступна.`
                  : secretStatus === 'no-local-key'
                    ? 'Введите сохранённый ключ восстановления секретных чатов или создайте ключ, если он ещё не создан.'
                    : 'Создайте отдельный ключ: сервер не сможет прочитать этот чат.'}
              </span>
            </div>
            {secretStatus !== 'peer-not-ready' ? (
              <button
                type="button"
                className="ms-secret-setup-btn"
                onClick={() => setSecretSetupMode(secretStatus === 'no-local-key' ? 'restore' : 'create')}
              >
                {secretStatus === 'no-local-key' ? 'Восстановить' : 'Настроить'}
              </button>
            ) : (
              <button
                type="button"
                className="ms-secret-setup-btn"
                onClick={() => setSecretRefreshKey((value) => value + 1)}
              >
                Проверить
              </button>
            )}
          </div>
        )}

        {/* Ключ собеседника сменился с прошлого раза. Обычно это переустановка приложения,
            но выглядит ровно так же, как подмена ключа сервером, — поэтому говорим прямо,
            блокируем отправку и предлагаем сверить заново, а не гасим молча. Закрыть
            плашку без сверки нельзя: новый ключ принимается только через проверку. */}
        {codeChanged && (
          <div className="ms-e2e-changed">
            <Icon name="shield" size={16} />
            <div>
              <strong>Код безопасности изменился</strong>
              <span>
                {nameOf(peer)} переустановил приложение или сменил устройство — либо ключ подменили. Отправка приостановлена, пока не сверите код заново.
              </span>
            </div>
            <button type="button" className="ms-e2e-changed-check" onClick={() => setVerifyOpen(true)}>
              Проверить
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
          {sendError && <div className="ms-attach-err">{sendError}</div>}
          {voiceSending && (
            <div className="ms-attach">
              <span className="ms-attach-load">Отправка голосового…</span>
            </div>
          )}
          {circleSending && (
            <div className="ms-attach">
              <span className="ms-attach-load">Отправка видеосообщения…</span>
            </div>
          )}
          {mobileRecording && (
            <div
              className={cx('ms-mobile-recording', recording && 'is-voice')}
              role={circleRecording ? 'group' : undefined}
              aria-label={circleRecording ? 'Запись видеосообщения' : undefined}
            >
              {circleRecording && (
                <div className={cx('ms-circle-rec-preview', circleCameraFacing === 'environment' && 'is-rear')}>
                  <video ref={circlePreviewRef} autoPlay muted playsInline />
                  <span className="ms-circle-rec-time">
                    <span className="ms-rec-dot" />
                    {fmtRec(recordSeconds)}
                  </span>
                </div>
              )}
              <div className={cx('ms-record-hint', recordGesture.cancelReady && 'is-cancel-ready')}>
                {recordGesture.locked ? 'Запись закреплена — нажмите отправить' : recordGesture.cancelReady ? 'Отпустите для отмены' : 'Отпустите, чтобы отправить'}
              </div>
            </div>
          )}
          {!isMobile && circleRecording ? (
            <div className="ms-circle-rec">
              <button type="button" className="ms-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
                <Icon name="trash" size={20} />
              </button>
              <div className="ms-circle-rec-preview">
                <video ref={circlePreviewRef} autoPlay muted playsInline />
                <span className="ms-circle-rec-time">
                  <span className="ms-rec-dot" />
                  {fmtRec(recordSeconds)}
                </span>
              </div>
              <button type="button" className="ms-send" title="Отправить видеосообщение" onClick={sendRecording}>
                <Icon name="send" size={20} />
              </button>
            </div>
          ) : !isMobile && recording ? (
            <div className="ms-rec-bar">
              <button type="button" className="ms-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
                <Icon name="trash" size={20} />
              </button>
              <div className="ms-rec-info">
                <span className="ms-rec-dot" />
                <RecordWave streamRef={recStreamRef} active={recording} />
                <span className="ms-rec-time">{fmtRec(recordSeconds)}</span>
              </div>
              <button type="button" className="ms-send" title="Отправить голосовое" onClick={sendRecording}>
                <Icon name="send" size={20} />
              </button>
            </div>
          ) : (
            <div className={cx('ms-comp-row', mobileRecording && 'is-recording', mobileRecording && recordGesture.cancelReady && 'is-cancel-ready')}>
              {mobileRecording && !recordGesture.locked && (
                <div className="ms-record-lock" aria-label="Свайп вверх — запись без удержания" style={{ opacity: 0.6 + recordGesture.lockProgress * 0.4, transform: `translateY(${-recordGesture.lockProgress * 8}px)` }}>
                  <Icon name="lock" size={18} />
                  <Icon name="chevron" size={16} />
                </div>
              )}
              {isMobile && circleRecording && circleCaptureRef.current?.canSwitchCamera && (
                <button
                  type="button"
                  className="ms-record-camera-switch"
                  title={circleCameraFacing === 'user' ? 'Переключить на заднюю камеру' : 'Переключить на переднюю камеру'}
                  disabled={circleCameraSwitching}
                  onMouseDown={keepFocusOnMouseDown}
                  onPointerDown={(e) => keepComposerFocusOnPointerDown(e, textareaRef.current)}
                  onClick={() => { void switchCircleCamera() }}
                >
                  <Icon name="camera-switch" size={21} />
                </button>
              )}
              <button
                ref={recordCancelRef}
                type="button"
                className={cx('ms-comp-ic', mobileRecording && 'ms-rec-cancel')}
                title={mobileRecording ? 'Отменить запись' : 'Прикрепить файл'}
                disabled={!!editingMessage || keyChangeBlocksSend}
                onPointerDown={mobileRecording ? (e) => keepComposerFocusOnPointerDown(e, textareaRef.current) : undefined}
                onClick={mobileRecording ? cancelRecording : () => fileInputRef.current?.click()}
              >
                <Icon name={mobileRecording ? 'trash' : 'paperclip'} size={20} />
              </button>
              <div className={'ms-comp-field' + (multiline ? ' multiline' : '')}>
                <textarea
                  ref={textareaRef}
                  value={text}
                  rows={1}
                  disabled={keyChangeBlocksSend}
                  // Мобилка: клавиатура сжимает экран — доматываем чат к последнему сообщению
                  onFocus={() => {
                    if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
                  }}
                  onPointerDown={() => {
                    if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
                  }}
                  onChange={(e) => {
                    setText(e.target.value)
                    if (e.target.value) notifyDmTyping(userId, thread)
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
                  placeholder={editingMessage ? 'Измените сообщение…' : isMobile ? 'Сообщение…' : `Сообщение для ${nameOf(peer)}`}
                />
                <button
                  type="button"
                  className="ms-comp-emoji"
                  title="Эмодзи, GIF и стикеры"
                  data-picker-toggle
                  disabled={mobileRecording}
                  onClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
                >
                  <Icon name="smile" size={20} />
                </button>
                {isMobile && recording && (
                  <div
                    className="ms-rec-info ms-record-voice"
                    role="group"
                    aria-label="Запись голосового"
                    style={{ opacity: recordGesture.cancelReady ? 0 : Math.max(0, 1 - recordGesture.dragProgress * 2) }}
                  >
                    <span className="ms-rec-dot" />
                    <RecordWave streamRef={recStreamRef} active={recording} />
                    <span className="ms-rec-time">{fmtRec(recordSeconds)}</span>
                  </div>
                )}
                <span
                  className="ms-record-track-hint"
                  aria-hidden="true"
                  style={mobileRecording ? { opacity: recordGesture.cancelReady ? 1 : recording ? 0 : Math.max(0, 1 - recordGesture.dragProgress * 2) } : undefined}
                >
                  {recordGesture.cancelReady ? 'Отпустите для отмены' : <><span className="ms-record-track-arrow">‹</span>К корзине для отмены</>}
                </span>
              </div>
              {(() => {
                const isSend = mobileRecording ? recordGesture.locked : !!editingMessage || canSubmitMessage
                const sendIcon = isSend ? 'send' : mobileRecording && recordGesture.cancelReady ? 'trash' : recordMode === 'mic' ? 'mic' : 'video'
                return (
                  <div className="ms-send-wrap" style={mobileRecording ? { transform: `translateX(${recordGesture.dragOffset}px)` } : undefined}>
                    <button
                      ref={sendBtnRef}
                      type={canSubmitMessage && !mobileRecording ? 'submit' : 'button'}
                      className={cx('ms-send', isMobile && (!isSend || mobileRecording) && 'ms-record-touch', mobileRecording && 'is-recording')}
                      disabled={uploading || voiceSending || circleSending || editingBusy || keyChangeBlocksSend || (!!editingMessage && !canSubmitMessage) || (thread === 'secret' && threadE2eStatus !== 'active')}
                      title={
                        mobileRecording
                          ? recordGesture.locked ? circleRecording ? 'Отправить видеосообщение' : 'Отправить голосовое' : recordGesture.cancelReady ? 'Отпустите для отмены' : 'Отпустите, чтобы отправить · Доведите до корзины для отмены'
                          : editingMessage
                          ? 'Сохранить изменения'
                          : canSubmitMessage
                            ? 'Отправить'
                            : isMobile
                              ? recordMode === 'mic'
                                ? 'Голосовое: удерживайте для записи, нажмите для видео'
                                : 'Видео: удерживайте для записи, нажмите для голосового'
                              : recordMode === 'mic'
                                ? 'Записать голосовое (правый клик — видео)'
                                : 'Записать видео (правый клик — голосовое)'
                      }
                      // Сохраняем фокус в поле: закрытие клавиатуры сдвигает кнопку
                      // под пальцем. Pointer-жест удержания от mousedown не зависит.
                      onMouseDown={isSend || isMobile ? keepFocusOnMouseDown : undefined}
                      onClick={(e) => {
                        if (isMobile) {
                          // Гасим click после отпускания, даже если кнопка уже стала
                          // отправкой текста: черновик не должен уйти вместе с записью.
                          if (!recordGesture.onClick(e, !isSend)) return
                          if (mobileRecording && recordGesture.locked) sendRecording()
                          return
                        }
                        if (isSend) return // отправку берёт на себя type=submit
                        void (recordMode === 'mic' ? startRecording : startCircleRecording)()
                      }}
                      // Правый клик по кнопке записи переключает микрофон ↔ видео (пока нет текста)
                      onContextMenu={(e) => {
                        if (isSend) return
                        e.preventDefault()
                        if (!isMobile) setRecordMode((m) => (m === 'mic' ? 'video' : 'mic'))
                      }}
                      onPointerDown={isMobile ? (e) => {
                        keepComposerFocusOnPointerDown(e, textareaRef.current)
                        recordGesture.onPointerDown(e, !isSend)
                      } : undefined}
                    >
                      <span key={sendIcon} className="ms-send-ic">
                        <Icon name={sendIcon} size={20} />
                      </span>
                    </button>
                  </div>
                )
              })()}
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
            <button type="button" onClick={() => { toggleSelect(menuFor.msg.id); setMenuFor(null) }}>
              <Icon name="check-double" size={16} /> Выбрать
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
            <button
              type="button"
              className="danger"
              onClick={() => {
                const m = menuFor.msg
                setMenuFor(null)
                removeDmMessage(m)
              }}
            >
              <Icon name="trash" size={16} /> Удалить
            </button>
          </div>
        </>
      )}

      {deleteDialog &&
        (() => {
          const hasOwn = deleteDialog.some((id) => {
            const m = messageStateRef.current.find((x) => x.id === id)
            return !!m && m.senderId === meId && !m.deletedAt
          })
          const n = deleteDialog.length
          return (
            <Modal title="Удаление" onClose={() => setDeleteDialog(null)}>
              <div className="ms-del-dialog">
                <p className="ms-del-text">
                  Вы точно хотите удалить {n > 1 ? `${n} сообщений` : 'это сообщение'}?
                </p>
                {hasOwn && (
                  <label className="ms-del-check">
                    <input
                      type="checkbox"
                      checked={deleteForAll}
                      onChange={(e) => setDeleteForAll(e.target.checked)}
                    />
                    <span>Удалить у всех</span>
                  </label>
                )}
                <div className="ms-del-buttons">
                  <button type="button" className="ms-del-opt ghost" onClick={() => setDeleteDialog(null)}>
                    Отмена
                  </button>
                  <button type="button" className="ms-del-opt danger" onClick={() => void confirmDelete(hasOwn && deleteForAll)}>
                    Удалить
                  </button>
                </div>
              </div>
            </Modal>
          )
        })()}

      {forwardOpen && (
        <Modal title={`Переслать (${selectedIds.size})`} onClose={() => setForwardOpen(false)}>
          <div className="ms-fwd-list">
            {(() => {
              const map = new Map<string, PersonUser>()
              for (const f of friends) map.set(f.id, f)
              for (const u of knownUsers.peers) map.set(u.id, u)
              map.delete(userId)
              const targets = [...map.values()]
              if (targets.length === 0) return <div className="ms-fwd-empty">Нет других чатов</div>
              return targets.map((u) => (
                <button type="button" key={u.id} className="ms-fwd-item" onClick={() => void forwardSelectedTo(u)}>
                  <Avatar name={nameOf(u)} url={u.avatarUrl} size={36} online={online.has(u.id)} />
                  <span className="ms-fwd-name">{nameOf(u)}</span>
                </button>
              ))
            })()}
          </div>
        </Modal>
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
          thread={thread}
          onClose={() => setVerifyOpen(false)}
          onVerifiedChange={(verified) => {
            setE2eVerified(verified)
            // Сверили новый код — предупреждать о его смене больше не о чем.
            if (verified) acceptChangedCode()
          }}
        />
      )}

      {secretSetupMode && (
        <SecretKeySetupModal
          mode={secretSetupMode}
          username={user.username}
          peerName={nameOf(peer)}
          onClose={() => setSecretSetupMode(null)}
          onReady={() => {
            setSecretSetupMode(null)
            setSecretRefreshKey((value) => value + 1)
          }}
        />
      )}

      {isMobile && infoOpen && <MobileInfoSheet onClose={() => setInfoOpen(false)}>{right}</MobileInfoSheet>}
    </>
  )
}

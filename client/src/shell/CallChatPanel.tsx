import { useEffect, useRef, useState, type FormEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Icon } from '../components/ui/Icon'
import { confirmDialog, notifyDialog } from '../components/ui/Dialogs'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Attachment, type DMMessage, type DMReactionSummary, type PersonUser } from '../app/AppData'
import { api } from '../lib/net/api'
import { keepFocusOnMouseDown, refocusComposer } from '../lib/composerFocus'
import { decryptList, encryptFile, getStatus } from '../lib/crypto/e2ee'
import {
  applyMessageUpdate,
  applyReactionUpdate,
  mergeDelivered,
  newDmClientId,
  replyPreviewText,
  withDeliveryFromRead,
} from '../lib/dmMessages'
import { formatDayLabel, formatTime, formatSize, isGifOnly, isStickerOnly, isEmojiOnly, renderContent } from '../lib/format'
import { highlight } from '../lib/highlight'
import { copyText, cx } from '../lib/ui'
import ChatMediaGallery, { hasChatMedia, type ChatMediaItem, type GalleryTab } from '../components/ChatMediaGallery'
import DmAttachmentView from '../components/DmAttachmentView'
import MediaPicker, { type MediaTab } from '../components/MediaPicker'
import ChatFileDropZone from '../components/chat/ChatFileDropZone'
import ComposerBanner from '../components/chat/ComposerBanner'
import MessageReactions from '../components/chat/MessageReactions'
import MessageText from '../components/chat/MessageText'
import ReplyQuote from '../components/chat/ReplyQuote'
import EmojiImg from '../components/EmojiImg'
import { QUICK_REACTIONS } from '../lib/reactions'
import { isVisualAttachment } from '../lib/messagePreview'
import { isVideoCircle } from '../lib/videoCircle'
import { MAX_ATTACHMENT_BYTES, attachmentTooLargeMessage } from '../lib/uploadLimits'
import '../pages/messages.css'

import Avatar from '../components/ui/Avatar'

interface Props {
  peer: PersonUser
  open: boolean
}

type CallChatSection = 'chat' | 'materials'

export const CALL_CHAT_MIN_HEIGHT = 240
const CALL_CHAT_DEFAULT_HEIGHT = 320
const CALL_CHAT_MAX_HEIGHT = 600
const CALL_CHAT_MAX_VIEWPORT_RATIO = 0.45
const CALL_CHAT_COMPACT_BREAKPOINT = 800
const CALL_CHAT_COMPACT_VIEWPORT_RATIO = 0.34
const CALL_CHAT_TINY_BREAKPOINT = 640
const CALL_CHAT_TINY_MIN_HEIGHT = 192
// Лента панели показывает хвост переписки: во время звонка листать всю историю незачем,
// а вот перейти к найденному поиском сообщению — да, и тогда окно расширяется.
const VISIBLE_MESSAGES_STEP = 50
const MAX_CLIPBOARD_ATTACHMENTS = 10

export function clampCallChatPanelHeight(height: number, viewportHeight: number): number {
  // Чат делит вертикальное место со сценой и контролами звонка.
  // Оставляем сцене больше половины окна, иначе плитки участников схлопываются.
  const viewportRatio = viewportHeight < CALL_CHAT_COMPACT_BREAKPOINT
    ? CALL_CHAT_COMPACT_VIEWPORT_RATIO
    : CALL_CHAT_MAX_VIEWPORT_RATIO
  const minHeight = viewportHeight < CALL_CHAT_TINY_BREAKPOINT
    ? CALL_CHAT_TINY_MIN_HEIGHT
    : CALL_CHAT_MIN_HEIGHT
  const viewportMax = Math.round(viewportHeight * viewportRatio)
  const maxAllowed = Math.max(minHeight, Math.min(CALL_CHAT_MAX_HEIGHT, viewportMax))
  return Math.max(minHeight, Math.min(maxAllowed, height))
}

export default function CallChatPanel({ peer, open }: Props) {
  const { token, user } = useAppCtx()
  const { socket, sendDm, editDm, deleteDm, markDmRead, setActiveDm, nameOf } = useAppData()
  const [messages, setMessages] = useState<DMMessage[]>([])
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [clipboardFiles, setClipboardFiles] = useState<File[]>([])
  const [activeSection, setActiveSection] = useState<CallChatSection>('chat')
  const [galleryTab, setGalleryTab] = useState<GalleryTab>('media')
  const [pinnedMsgs, setPinnedMsgs] = useState<DMMessage[]>([])
  const [copyAction, setCopyAction] = useState<{ messageId: string; text: string; label: string } | null>(null)
  const [replyTo, setReplyTo] = useState<DMMessage | null>(null)
  const [editingMessage, setEditingMessage] = useState<DMMessage | null>(null)
  const [editingBusy, setEditingBusy] = useState(false)
  const [editError, setEditError] = useState('')
  const [menuFor, setMenuFor] = useState<{ message: DMMessage; x: number; y: number } | null>(null)
  // Поиск по переписке прямо во время разговора. Панель держит в ленте только последние
  // сообщения, поэтому у поиска два дела: догрузить остальную историю и показать найденное.
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchScanned, setSearchScanned] = useState(0)
  const [searchError, setSearchError] = useState('')
  const [searchRetryKey, setSearchRetryKey] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  // Сколько последних сообщений показываем в ленте. Растёт, когда переходим к найденному
  // сообщению из глубины переписки, — иначе прыгать было бы некуда.
  const [visibleCount, setVisibleCount] = useState(VISIBLE_MESSAGES_STEP)
  const searchRunRef = useRef(0)
  const bottomRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const draftBeforeEditRef = useRef('')

  useEffect(() => { setClipboardFiles([]) }, [peer.id])

  // Авто-рост поля ввода под текст (как в обычной переписке): без него перенос строки
  // оставлял поле высотой в одну строку и верхние строки уезжали под скролл — их не было видно.
  // multiline — стало больше одной строки: радиус «пилюли» на высоком поле выглядит уродливо.
  const [multiline, setMultiline] = useState(false)
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    const sh = ta.scrollHeight
    if (text) ta.style.height = Math.min(sh, 120) + 'px'
    setMultiline(!!text && sh > 34)
  }, [text])

  // MediaPicker (emoji / GIF / стикеры)
  const [pickerTab, setPickerTab] = useState<MediaTab | null>(null)

  // Голосовые сообщения
  const [recording, setRecording] = useState(false)
  const [recordSeconds, setRecordSeconds] = useState(0)
  const [voiceSending, setVoiceSending] = useState(false)
  const [voiceError, setVoiceError] = useState('')
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const recChunksRef = useRef<Blob[]>([])
  const recStreamRef = useRef<MediaStream | null>(null)
  const recTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const recCancelRef = useRef(false)

  // E2EE статус (нужен для шифрования голосовых и вложений)
  const [e2eStatus, setE2eStatus] = useState<'active' | 'peer-not-ready' | 'unavailable'>('peer-not-ready')
  useEffect(() => {
    let cancelled = false
    void getStatus(peer.id)
      .then((s) => { if (!cancelled) setE2eStatus(s) })
      .catch(() => { if (!cancelled) setE2eStatus('unavailable') })
    return () => { cancelled = true }
  }, [peer.id])

  // ── Динамический точный расчет позиции стрелки над кнопкой «Чат» ──
  const [arrowX, setArrowX] = useState<number | null>(null)
  useEffect(() => {
    if (!open) return
    function updateArrowPos() {
      const trigger =
        document.querySelector('.cs-dctls .cs-chat-trigger') ||
        document.querySelector('.cs-mctls .cs-chat-trigger') ||
        document.querySelector('.cs-chat-trigger')
      const panel = document.querySelector('.cs-chat-inline')
      if (trigger && panel) {
        const tRect = trigger.getBoundingClientRect()
        const pRect = panel.getBoundingClientRect()
        setArrowX(Math.round(tRect.left + tRect.width / 2 - pRect.left))
      }
    }
    updateArrowPos()
    const timer1 = requestAnimationFrame(updateArrowPos)
    const timer2 = setTimeout(updateArrowPos, 100)
    window.addEventListener('resize', updateArrowPos)
    return () => {
      cancelAnimationFrame(timer1)
      clearTimeout(timer2)
      window.removeEventListener('resize', updateArrowPos)
    }
  }, [open])

  useEffect(() => {
    if (open) return
    closeSearch()
    setVisibleCount(VISIBLE_MESSAGES_STEP)
    setActiveSection('chat')
    setGalleryTab('media')
    setReplyTo(null)
    setEditingMessage(null)
    setEditingBusy(false)
    setEditError('')
    setMenuFor(null)
    setCopyAction(null)
  }, [open])

  // ── Загрузка сообщений ──
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setActiveDm(peer.id)
    markDmRead(peer.id)
    setLoading(true)
    setError('')
    api
      .getDmMessages(peer.id, token, undefined, 50)
      .then(async (result) => {
        const decrypted = await decryptList<DMMessage>(peer.id, result.messages || [])
        if (!cancelled) {
          setMessages(withDeliveryFromRead(decrypted, user.id, result.peerReadAt ?? null))
          setHasMore(!!result.hasMore)
          setNextCursor(result.nextCursor || null)
          setVisibleCount(VISIBLE_MESSAGES_STEP)
        }
      })
      .catch(() => { if (!cancelled) setError('Не удалось загрузить чат') })
      .finally(() => { if (!cancelled) setLoading(false) })
    // Закреплённые тянем отдельным запросом: они могут быть старше загруженного хвоста,
    // а «Материалы» должны показывать их все, а не только попавшие в ленту.
    api
      .getPinnedDms(peer.id, token)
      .then(async (result) => {
        const decrypted = await decryptList<DMMessage>(peer.id, result.messages || [])
        if (!cancelled) setPinnedMsgs(decrypted)
      })
      .catch(() => { if (!cancelled) setPinnedMsgs([]) })
    return () => {
      cancelled = true
      setActiveDm(null)
    }
  }, [open, peer.id, token, user.id, markDmRead, setActiveDm])

  // ── Сокет: входящие сообщения ──
  useEffect(() => {
    if (!open || !socket) return
    async function onMessage(message: DMMessage) {
      const otherId = message.senderId === user.id ? message.recipientId : message.senderId
      if (otherId !== peer.id) return
      const [openMessage] = await decryptList<DMMessage>(peer.id, [message])
      setMessages((current) => mergeDelivered(current, { ...openMessage, delivery: 'sent' }))
      if (message.senderId !== user.id) markDmRead(peer.id)
    }
    async function onUpdated(message: DMMessage) {
      const otherId = message.senderId === user.id ? message.recipientId : message.senderId
      if (otherId !== peer.id) return
      const [openMessage] = await decryptList<DMMessage>(peer.id, [message])
      setMessages((current) => applyMessageUpdate(current, openMessage))
      setPinnedMsgs((current) =>
        openMessage.deletedAt
          ? current.filter((item) => item.id !== openMessage.id)
          : applyMessageUpdate(current, openMessage)
      )
      setReplyTo((current) => (current?.id === openMessage.id ? (openMessage.deletedAt ? null : openMessage) : current))
      setEditingMessage((current) => (current?.id === openMessage.id ? (openMessage.deletedAt ? null : openMessage) : current))
      setMenuFor((current) =>
        current?.message.id === openMessage.id
          ? (openMessage.deletedAt ? null : { ...current, message: openMessage })
          : current
      )
    }
    function onReactions(payload: { messageId: string; reactions: DMReactionSummary[] }) {
      if (!payload?.messageId || !Array.isArray(payload.reactions)) return
      setMessages((current) => applyReactionUpdate(current, payload.messageId, payload.reactions))
      setMenuFor((current) =>
        current?.message.id === payload.messageId
          ? { ...current, message: { ...current.message, reactions: payload.reactions } }
          : current
      )
    }
    socket.on('dm_message', onMessage)
    socket.on('dm_message_updated', onUpdated)
    socket.on('dm_reactions_updated', onReactions)
    return () => {
      socket.off('dm_message', onMessage)
      socket.off('dm_message_updated', onUpdated)
      socket.off('dm_reactions_updated', onReactions)
    }
  }, [open, socket, peer.id, user.id, markDmRead])

  // Автоскролл к последнему сообщению
  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ block: 'end' })
  }, [messages, loading])

  // Остановить запись при закрытии панели
  useEffect(() => {
    if (!open && recording) cancelRecording()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Размонтирование во время записи (звонок оборвался — CallScreen отдаёт null) микрофон
  // сам не отпускает: onstop доедет уже до снятого компонента, а дорожка останется
  // захваченной до перезагрузки страницы — с горящим индикатором микрофона у пользователя.
  // Поэтому глушим дорожки здесь напрямую, не полагаясь на цепочку колбэков и состояние.
  useEffect(() => {
    return () => {
      recCancelRef.current = true
      try {
        mediaRecorderRef.current?.stop()
      } catch {
        /* запись уже остановлена — нас интересуют только дорожки ниже */
      }
      recStreamRef.current?.getTracks().forEach((track) => track.stop())
      recStreamRef.current = null
      clearInterval(recTimerRef.current)
    }
  }, [])

  // ── Отправка текстового сообщения ──
  async function sendMessage(content: string, attachment?: Attachment, fileKey?: string, reply?: DMMessage | null) {
    const clientId = newDmClientId()
    const optimistic: DMMessage = {
      id: `pending:${clientId}`,
      clientId,
      content,
      createdAt: new Date().toISOString(),
      senderId: user.id,
      recipientId: peer.id,
      delivery: 'sending',
      attachmentUrl: attachment?.url ?? null,
      attachmentName: attachment?.name ?? null,
      attachmentType: attachment?.type ?? null,
      attachmentSize: attachment?.size ?? null,
      replyToId: reply?.id ?? null,
      replyTo: reply
        ? {
            id: reply.id,
            content: reply.content,
            senderId: reply.senderId,
            attachmentUrl: reply.attachmentUrl ?? null,
            attachmentName: reply.attachmentName ?? null,
            attachmentType: reply.attachmentType ?? null,
            editedAt: reply.editedAt ?? null,
            deletedAt: reply.deletedAt ?? null,
            sender: reply.sender,
          }
        : null,
      sender: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
      recipient: peer,
    }
    setMessages((current) => [...current, optimistic])
    setError('')
    try {
      const delivered = await sendDm(peer, content, attachment, fileKey, clientId, reply?.id)
      setMessages((current) => mergeDelivered(current, delivered))
    } catch (reason) {
      setMessages((current) =>
        current.map((m) => (m.clientId === clientId ? { ...m, delivery: 'error' as const } : m))
      )
      setError(reason instanceof Error ? reason.message : 'Не удалось отправить сообщение')
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (editingMessage) {
      await saveEditedMessage()
      return
    }
    const content = text.trim()
    if (uploading || voiceSending || (!content && clipboardFiles.length === 0)) return
    const selectedReply = replyTo
    setText('')
    setReplyTo(null)
    setPickerTab(null)
    refocusComposer(textareaRef.current)
    if (clipboardFiles.length > 0) {
      const remaining = await uploadFiles(clipboardFiles, { content, reply: selectedReply })
      setClipboardFiles(remaining)
      if (remaining.length === clipboardFiles.length) {
        setText(content)
        setReplyTo(selectedReply)
      }
    } else {
      await sendMessage(content, undefined, undefined, selectedReply)
    }
  }

  function sendGif(url: string) {
    if (editingMessage) return
    const selectedReply = replyTo
    setReplyTo(null)
    setPickerTab(null)
    void sendMessage(url, undefined, undefined, selectedReply)
  }

  // Отправка вложений: и по кнопке «скрепка», и перетаскиванием файлов в панель.
  // Файлы уходят по одному сообщением каждый — так же, как их показывает переписка.
  async function uploadFiles(files: File[], draft?: { content: string; reply: DMMessage | null }) {
    if (uploading || editingMessage || files.length === 0) return files
    setUploading(true)
    setError('')
    let tooLarge = 0
    let failed = 0
    const remaining: File[] = []
    let firstAttachment = true
    try {
      for (const file of files) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          tooLarge += 1
          remaining.push(file)
          continue
        }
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
          const selectedReply = draft ? (firstAttachment ? draft.reply : null) : replyTo
          setReplyTo(null)
          await sendMessage(firstAttachment ? draft?.content || '' : '', res, fileKey, selectedReply)
          firstAttachment = false
        } catch {
          failed += 1
          remaining.push(file)
        }
      }
      if (tooLarge && !failed) setError(attachmentTooLargeMessage)
      else if (failed) setError('Не удалось загрузить файл')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
    return remaining
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    await uploadFiles(Array.from(e.target.files || []))
  }

  // ── Голосовые сообщения ──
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
    setVoiceError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      recStreamRef.current = stream
      const mime = recMime()
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      recChunksRef.current = []
      recCancelRef.current = false
      mr.ondataavailable = (e) => { if (e.data && e.data.size) recChunksRef.current.push(e.data) }
      mr.onstop = onRecordStop
      mediaRecorderRef.current = mr
      mr.start()
      setRecording(true)
      setRecordSeconds(0)
      let sec = 0
      recTimerRef.current = setInterval(() => {
        sec += 1
        setRecordSeconds(sec)
        if (sec >= 300) sendRecording()
      }, 1000)
    } catch {
      setVoiceError('Нет доступа к микрофону')
    }
  }
  function cancelRecording() {
    recCancelRef.current = true
    mediaRecorderRef.current?.stop()
  }
  function sendRecording() {
    if (!recording) return
    recCancelRef.current = false
    mediaRecorderRef.current?.stop()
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
      await sendMessage('', res, fileKey, selectedReply)
    } catch {
      setVoiceError('Не удалось отправить голосовое')
    } finally {
      setVoiceSending(false)
    }
  }
  function fmtRec(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

  // ── Изменение высоты панели перетаскиванием (drag resize) ──
  const [panelHeight, setPanelHeight] = useState(CALL_CHAT_DEFAULT_HEIGHT)
  const isDraggingRef = useRef(false)
  const startYRef = useRef(0)
  const startHRef = useRef(CALL_CHAT_DEFAULT_HEIGHT)

  useEffect(() => {
    if (!open) return
    const fitToViewport = () => {
      setPanelHeight((height) => clampCallChatPanelHeight(height, window.innerHeight))
    }
    fitToViewport()
    window.addEventListener('resize', fitToViewport)
    return () => window.removeEventListener('resize', fitToViewport)
  }, [open])

  function startResize(e: React.MouseEvent | React.TouchEvent) {
    e.preventDefault()
    isDraggingRef.current = true
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY
    startYRef.current = clientY
    startHRef.current = panelHeight

    function onMove(moveEvent: MouseEvent | TouchEvent) {
      if (!isDraggingRef.current) return
      const currentY = 'touches' in moveEvent ? moveEvent.touches[0].clientY : moveEvent.clientY
      const deltaY = startYRef.current - currentY // тянем вверх -> высота растёт
      const newHeight = clampCallChatPanelHeight(startHRef.current + deltaY, window.innerHeight)
      setPanelHeight(newHeight)
    }

    function onEnd() {
      isDraggingRef.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onEnd)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onEnd)
    window.addEventListener('touchmove', onMove)
    window.addEventListener('touchend', onEnd)
  }

  async function loadAllMedia(): Promise<ChatMediaItem[]> {
    const media: DMMessage[] = []
    let cursor: string | null = null
    let more = true

    while (more) {
      const page = await api.getDmMessages(peer.id, token, cursor || undefined, 100)
      const decrypted = await decryptList<DMMessage>(peer.id, page.messages || [])
      media.push(...decrypted.filter(hasChatMedia))
      more = !!page.hasMore
      cursor = page.nextCursor || null
      if (!cursor) break
    }

    return media
  }

  // ── Поиск по переписке во время звонка ──
  const sq = searchQuery.trim().toLocaleLowerCase('ru-RU')
  const searchResults = sq
    ? messages
        .filter((message) => {
          if (message.deletedAt) return false
          const searchable = `${message.content}\n${message.attachmentName || ''}`.toLocaleLowerCase('ru-RU')
          return searchable.includes(sq)
        })
        .reverse()
    : []

  // Личка сквозная-шифрованная, сервер искать не может: догружаем страницы, расшифровываем
  // их здесь и ищем по памяти этой вкладки — тем же способом, что и на странице переписки.
  useEffect(() => {
    const runId = ++searchRunRef.current
    if (!open || !searchOpen || sq.length < 2 || loading || !hasMore || !nextCursor) {
      if (!searchOpen || sq.length < 2) {
        setSearchLoading(false)
        setSearchError('')
      }
      return
    }

    let cancelled = false
    const requestedPeerId = peer.id
    const initialCursor = nextCursor
    setSearchLoading(true)
    setSearchError('')
    // Пауза, чтобы не дёргать сервер на каждую букву запроса.
    const timer = setTimeout(() => {
      void (async () => {
        let cursor: string | null = initialCursor
        let more = true
        let totalScanned = messages.length
        let older: DMMessage[] = []
        setSearchScanned(totalScanned)

        try {
          while (cursor && more && !cancelled && searchRunRef.current === runId) {
            const page = await api.getDmMessages(requestedPeerId, token, cursor, 100)
            const decrypted = await decryptList<DMMessage>(requestedPeerId, page.messages || [])
            const olderPage = withDeliveryFromRead(decrypted, user.id, page.peerReadAt ?? null)
            older = [...olderPage, ...older]
            totalScanned += olderPage.length
            if (!cancelled && searchRunRef.current === runId) setSearchScanned(totalScanned)

            more = !!page.hasMore
            cursor = page.nextCursor || null
            if (olderPage.length === 0) break
          }

          if (cancelled || searchRunRef.current !== runId) return
          setMessages((current) => {
            const known = new Set(current.map((message) => message.id))
            return [...older.filter((message) => !known.has(message.id)), ...current]
          })
          setHasMore(more)
          setNextCursor(cursor)
        } catch {
          if (!cancelled && searchRunRef.current === runId) setSearchError('Не удалось проверить всю историю')
        } finally {
          if (!cancelled && searchRunRef.current === runId) setSearchLoading(false)
        }
      })()
    }, 300)

    return () => {
      cancelled = true
      clearTimeout(timer)
      if (searchRunRef.current === runId) setSearchLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, searchOpen, sq, peer.id, token, user.id, loading, hasMore, nextCursor, searchRetryKey])

  function openSearch() {
    setSearchOpen(true)
    setSearchQuery('')
    setSearchError('')
    setSearchScanned(messages.length)
    setPickerTab(null)
    setMenuFor(null)
    setCopyAction(null)
    setActiveSection('chat')
  }

  function closeSearch() {
    searchRunRef.current += 1
    setSearchOpen(false)
    setSearchQuery('')
    setSearchLoading(false)
    setSearchError('')
  }

  // Переход к найденному сообщению: сначала раскрываем ленту до него (панель показывает
  // только хвост переписки), потом подсвечиваем.
  function openSearchResult(messageId: string) {
    const index = messages.findIndex((message) => message.id === messageId)
    closeSearch()
    if (index >= 0) setVisibleCount((count) => Math.max(count, messages.length - index + 5))
    // Лента могла только что раскрыться — если узла ещё нет, пробуем ещё раз после отрисовки.
    requestAnimationFrame(() => {
      if (!scrollToMessage(messageId)) window.setTimeout(() => scrollToMessage(messageId), 80)
    })
  }

  // Переход к закреплённому сообщению из «Материалов»: панель показывает только хвост
  // переписки, поэтому сначала возвращаемся в ленту и раскрываем её до нужного места.
  function openPinnedMessage(messageId: string) {
    setActiveSection('chat')
    openSearchResult(messageId)
  }

  function focusComposer() {
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function beginReply(message: DMMessage) {
    if (message.deletedAt || message.delivery === 'sending' || message.delivery === 'error') return
    if (editingMessage) finishEditing()
    setReplyTo(message)
    setPickerTab(null)
    setMenuFor(null)
    setCopyAction(null)
    focusComposer()
  }

  function finishEditing() {
    setEditingMessage(null)
    setEditingBusy(false)
    setEditError('')
    setText(draftBeforeEditRef.current)
    draftBeforeEditRef.current = ''
    focusComposer()
  }

  function beginEdit(message: DMMessage) {
    if (
      message.senderId !== user.id ||
      message.deletedAt ||
      !message.content ||
      message.delivery === 'sending' ||
      message.delivery === 'error' ||
      recording ||
      voiceSending
    ) return
    draftBeforeEditRef.current = text
    setEditingMessage(message)
    setReplyTo(null)
    setEditError('')
    setText(message.content)
    setPickerTab(null)
    setMenuFor(null)
    setCopyAction(null)
    focusComposer()
  }

  async function saveEditedMessage() {
    if (!editingMessage || editingBusy) return
    const nextText = text.trim()
    if (!nextText || nextText === editingMessage.content.trim()) return
    setEditingBusy(true)
    setEditError('')
    try {
      const updated = await editDm(peer, editingMessage.id, nextText)
      setMessages((current) => applyMessageUpdate(current, updated))
      finishEditing()
    } catch (reason) {
      setEditingBusy(false)
      setEditError(reason instanceof Error ? reason.message : 'Не удалось изменить сообщение')
    }
  }

  async function removeMessage(message: DMMessage) {
    if (message.senderId !== user.id || message.deletedAt) return
    if (!(await confirmDialog({ title: 'Удалить это сообщение для всех?', confirmLabel: 'Удалить', danger: true }))) return
    try {
      const updated = await deleteDm(peer, message.id)
      setMessages((current) => applyMessageUpdate(current, updated))
      if (replyTo?.id === message.id) setReplyTo(null)
      if (editingMessage?.id === message.id) finishEditing()
      setCopyAction((current) => (current?.messageId === message.id ? null : current))
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось удалить сообщение')
    }
  }

  async function toggleReaction(message: DMMessage, emoji: string) {
    setMenuFor(null)
    if (!socket?.connected) {
      notifyDialog('Нет соединения с сервером')
      return
    }
    try {
      const result = await new Promise<{ messageId: string; reactions: DMReactionSummary[] }>((resolve, reject) => {
        socket.timeout(10_000).emit(
          'dm_reaction_toggle',
          { messageId: message.id, emoji },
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
      setMessages((current) => applyReactionUpdate(current, result.messageId, result.reactions))
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось изменить реакцию')
    }
  }

  async function togglePin(message: DMMessage) {
    setMenuFor(null)
    try {
      const result = await api.togglePinDm(message.id, token)
      setMessages((current) =>
        current.map((item) => (item.id === message.id ? { ...item, pinned: result.pinned } : item))
      )
      setPinnedMsgs((current) =>
        result.pinned
          ? [{ ...message, pinned: true }, ...current.filter((item) => item.id !== message.id)]
          : current.filter((item) => item.id !== message.id)
      )
    } catch {
      notifyDialog('Не удалось изменить закрепление сообщения')
    }
  }

  function showMessageMenu(message: DMMessage, clientX: number, clientY: number) {
    if (message.deletedAt || message.delivery === 'sending' || message.delivery === 'error') return
    const width = 238
    const height = message.senderId === user.id ? 310 : 230
    setCopyAction(null)
    setMenuFor({
      message,
      x: Math.max(8, Math.min(clientX, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(clientY, window.innerHeight - height - 8)),
    })
  }

  function openMessageMenu(event: ReactMouseEvent<HTMLDivElement>, message: DMMessage) {
    if (window.getSelection()?.toString()) return
    event.preventDefault()
    showMessageMenu(message, event.clientX, event.clientY)
  }

  function openMessageMenuFromButton(event: ReactMouseEvent<HTMLButtonElement>, message: DMMessage) {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    showMessageMenu(message, rect.left, rect.bottom + 4)
  }

  function scrollToMessage(messageId: string): boolean {
    const element = document.querySelector<HTMLElement>(`[data-call-message-id="${messageId}"]`)
    if (!element) return false
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    element.classList.remove('flash')
    requestAnimationFrame(() => element.classList.add('flash'))
    window.setTimeout(() => element.classList.remove('flash'), 1100)
    return true
  }

  useEffect(() => {
    if (!menuFor) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuFor(null)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [menuFor])

  const canSubmit = editingMessage
    ? !!text.trim() && text.trim() !== editingMessage.content.trim()
    : !!text.trim() || clipboardFiles.length > 0

  function showCopyAction(event: ReactMouseEvent<HTMLDivElement>, message: DMMessage) {
    if (!message.content || message.deletedAt) return
    const target = event.target as HTMLElement
    if (target.closest('button, input, textarea, audio, video')) return

    const link = target.closest<HTMLAnchorElement>('a[href]')
    const selection = window.getSelection()?.toString().trim() || ''
    if (selection) {
      setCopyAction(null)
      return
    }
    const value = link?.href || message.content
    const label = link ? 'Копировать ссылку' : 'Копировать текст'
    setCopyAction({ messageId: message.id, text: value, label })
  }

  async function runCopyAction() {
    const action = copyAction
    if (!action) return
    await copyText(action.text)
    // Скопировали — подсказку сразу убираем: это разовое действие, а не режим.
    setCopyAction((current) => (current && current.messageId === action.messageId && current.text === action.text ? null : current))
  }

  function showSection(section: CallChatSection) {
    setPickerTab(null)
    setCopyAction(null)
    setMenuFor(null)
    setActiveSection(section)
  }

  function changeGalleryTab(tab: GalleryTab) {
    setGalleryTab(tab)
    setActiveSection('materials')
  }

  return (
    <section
      className={cx('cs-chat-inline', open && 'open', pickerTab && 'picker-open')}
      style={
        open
          ? {
              height: `${panelHeight}px`,
              maxHeight: `${panelHeight}px`,
              ...(arrowX !== null ? ({ '--chat-arrow-x': `${arrowX}px` } as React.CSSProperties) : {}),
            }
          : undefined
      }
      role="dialog"
      aria-modal="true"
      aria-label={`Чат с ${nameOf(peer)}`}
      aria-hidden={!open}
    >
      <span className="cs-chat-arrow" aria-hidden="true" />
      <span
        className="cs-chat-grab"
        aria-hidden="true"
        onMouseDown={startResize}
        onTouchStart={startResize}
        title="Потяните вверх или вниз для изменения размера чата"
      />
      <header className="cs-chat-head">
        <nav className="cs-chat-nav" role="tablist" aria-label="Разделы чата звонка">
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'chat'}
            className={cx('cs-chat-nav-tab', activeSection === 'chat' && 'active')}
            onClick={() => showSection('chat')}
          >
            Чат
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSection === 'materials'}
            className={cx('cs-chat-nav-tab', activeSection === 'materials' && 'active')}
            onClick={() => showSection('materials')}
          >
            Материалы
          </button>
        </nav>
        <button
          type="button"
          className={cx('cs-chat-search-btn', searchOpen && 'active')}
          title="Поиск по переписке"
          aria-label="Поиск по переписке"
          aria-pressed={searchOpen}
          onClick={() => (searchOpen ? closeSearch() : openSearch())}
        >
          <Icon name="search" size={16} />
        </button>
      </header>

      {searchOpen && (
        <div className="ms-search-bar cs-chat-search-bar">
          <Icon name="search" size={16} />
          <input
            autoFocus
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                closeSearch()
              }
            }}
            placeholder={`Поиск по переписке с ${nameOf(peer)}`}
          />
          {searchLoading ? (
            <span className="ms-search-progress" title="История расшифровывается только на этом устройстве">
              <span className="ms-search-spinner" /> {searchScanned}
            </span>
          ) : (
            sq.length >= 2 && <span className="ms-search-count">{searchResults.length}</span>
          )}
          <button type="button" className="ms-search-x" title="Закрыть поиск" onClick={closeSearch}>
            <Icon name="close" size={16} />
          </button>
        </div>
      )}

      {searchOpen && !!sq && (
        <div className="ms-search-results cs-chat-search-results" aria-live="polite">
          {sq.length < 2 ? (
            <div className="ms-search-state">Введите хотя бы 2 символа</div>
          ) : searchLoading ? (
            <div className="ms-search-state">
              <span className="ms-search-spinner" /> Проверяем переписку на этом устройстве…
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
                {e2eStatus === 'active' && (
                  <span>
                    <Icon name="lock" size={12} /> поиск выполнен локально
                  </span>
                )}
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
                      {message.senderId === user.id ? 'Вы' : nameOf(peer)} · {formatDayLabel(message.createdAt)},{' '}
                      {formatTime(message.createdAt)}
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

      <div className="cs-chat-layout" data-view={activeSection}>
        <div
          className="cs-chat-conversation"
          aria-hidden={activeSection !== 'chat'}
          inert={activeSection !== 'chat'}
        >
        <ChatFileDropZone
          className="cs-chat-drop"
          disabled={uploading || !!editingMessage}
          onFiles={(files) => void uploadFiles(files)}
          onPasteFiles={(files) => {
            if (clipboardFiles.length + files.length > MAX_CLIPBOARD_ATTACHMENTS) {
              setError(`Можно отправить не больше ${MAX_CLIPBOARD_ATTACHMENTS} файлов за раз`)
            }
            setClipboardFiles((current) => [...current, ...files].slice(0, MAX_CLIPBOARD_ATTACHMENTS))
          }}
        >
        <div className="cs-chat-messages" aria-live="polite">
        {loading && <div className="cs-chat-state">Загружаем сообщения…</div>}
        {!loading && messages.length === 0 && <div className="cs-chat-state">Сообщений пока нет</div>}
        {messages.slice(-visibleCount).map((message) => {
          const mine = message.senderId === user.id
          const senderName = mine ? 'Вы' : (message.sender?.displayName || message.sender?.username || nameOf(peer))
          const senderAvatar = mine ? user.avatarUrl : (message.sender?.avatarUrl ?? peer.avatarUrl)

          // A missed call is an event in the conversation, not an empty message. The
          // regular DM page renders it as the same centered system marker; keep the
          // in-call chat consistent and do not expose message actions for the event.
          if (message.kind === 'missed_call') {
            return (
              <div className="ms-system" key={message.id} data-call-message-id={message.id}>
                <Icon name="phone" size={14} className="ms-system-ic" />
                <span>{mine ? 'Вы звонили — не дозвонились' : 'Пропущенный звонок'}</span>
                <span className="ms-system-time">{formatTime(message.createdAt)}</span>
              </div>
            )
          }

          // Пузырь вокруг картинки/видео: от него остаётся только тонкая обводка, как
          // в обычной переписке (плотная заливка вокруг снимка читается второй рамкой),
          // а у кружка нет и её. Ровно те же условия, что на странице лички.
          const circleOnly =
            !message.deletedAt &&
            !message.replyTo &&
            !message.content &&
            isVideoCircle(message.attachmentName, message.attachmentType || '')
          const slim = !message.deletedAt && !circleOnly && isVisualAttachment(message)
          // Одна гифка/стикер или одни эмодзи — тоже без плотного пузыря: вокруг картинки
          // он читается цветной рамкой, а крупные эмодзи в нём выглядят наклейкой.
          const bare = !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content
          const mediaOnly = bare && isGifOnly(message.content)
          const stickerOnly = bare && isStickerOnly(message.content)
          const emojiOnly = bare && isEmojiOnly(message.content)

          // Время, «изменено», закрепление и состояние отправки. Без реакций плашка
          // прижата к правому краю последней строки текста (float). С реакциями она
          // переезжает в общий подвал пузыря: реакции слева, время справа.
          const foot = (
            <div className="cs-chat-msg-foot">
              {message.editedAt && !message.deletedAt && <small className="cs-chat-edited">изменено</small>}
              {message.pinned && <Icon name="pin" size={11} />}
              <span className="cs-chat-msg-time">{formatTime(message.createdAt)}</span>
              {/* Состояние отправки своими же значками, что и в переписке: часы —
                  уходит, галочка — доставлено, две — прочитано. Словами «отправка…»
                  подпись растягивалась вдвое и не влезала плашкой поверх снимка. */}
              {mine &&
                (message.delivery === 'error' ? (
                  <span className="cs-chat-msg-status error">ошибка</span>
                ) : message.delivery === 'sending' ? (
                  <span className="ms-delivery sending" title="Отправляется">
                    <Icon name="clock" size={13} />
                  </span>
                ) : message.delivery === 'read' ? (
                  <span className="ms-delivery read" title="Прочитано">
                    <Icon name="check-double" size={15} />
                  </span>
                ) : (
                  <span className="ms-delivery" title="Доставлено">
                    <Icon name="check" size={14} />
                  </span>
                ))}
            </div>
          )
          const reactions = !message.deletedAt && message.reactions?.length ? message.reactions : undefined

          return (
            <div
              className={cx('cs-chat-msg-row', mine && 'mine', message.pinned && 'pinned')}
              key={message.id}
              data-call-message-id={message.id}
            >
              <div className="cs-chat-msg-av">
                <Avatar name={senderName} url={senderAvatar} size={36} />
              </div>
              <div className="cs-chat-msg-col">
                {/* Ни имени автора, ни отдельной строки над пузырём: в личке собеседников
                    двое, их различает аватар, а время и состояние отправки ушли внутрь
                    пузыря — в низкой панели звонка каждая строка на счету. */}
                {copyAction?.messageId === message.id && (
                  <button
                    type="button"
                    className="cs-chat-copy-action"
                    onClick={() => void runCopyAction()}
                  >
                    <Icon name="copy" size={14} />
                    {copyAction.label}
                  </button>
                )}
                <div
                  className={cx(
                    'cs-chat-bubble',
                    message.deletedAt && 'deleted',
                    slim && 'slim',
                    circleOnly && 'circle',
                    mediaOnly && 'media-only',
                    stickerOnly && 'sticker-only',
                    emojiOnly && 'emoji-only'
                  )}
                  onClickCapture={(event) => showCopyAction(event, message)}
                  onDoubleClick={(event) => {
                    if (!window.getSelection()?.toString()) {
                      event.preventDefault()
                      beginReply(message)
                    }
                  }}
                  onContextMenu={(event) => openMessageMenu(event, message)}
                >
                  {message.deletedAt ? (
                    <i>Сообщение удалено</i>
                  ) : (
                    <>
                      {message.replyTo && (
                        <ReplyQuote
                          name={
                            message.replyTo.sender
                              ? nameOf(message.replyTo.sender)
                              : message.replyTo.senderId === user.id
                                ? 'Вы'
                                : nameOf(peer)
                          }
                          preview={replyPreviewText(message.replyTo)}
                          onClick={() => scrollToMessage(message.replyTo!.id)}
                        />
                      )}
                      {message.content && (
                        <MessageText
                          text={message.content}
                          own={message.senderId === user.id}
                          render={(value) => renderContent(value, undefined, undefined, undefined, undefined, message.encrypted ? undefined : token)}
                        />
                      )}
                      {message.attachmentUrl && (
                        <DmAttachmentView
                          url={message.attachmentUrl}
                          fileKey={message.fileKey}
                          mimeType={message.attachmentType || ''}
                          name={message.attachmentName || 'файл'}
                        />
                      )}
                    </>
                  )}
                  {reactions ? (
                    <div className="cs-chat-msg-bottom">
                      <MessageReactions
                        reactions={reactions}
                        onToggle={(emoji) => void toggleReaction(message, emoji)}
                      />
                      {foot}
                    </div>
                  ) : (
                    foot
                  )}
                </div>
              </div>
              {!message.deletedAt && message.delivery !== 'sending' && message.delivery !== 'error' && (
                <button
                  type="button"
                  className="ms-message-more cs-chat-message-more"
                  aria-label="Действия сообщения"
                  onClick={(event) => openMessageMenuFromButton(event, message)}
                >
                  ⋯
                </button>
              )}
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      {error && <div className="cs-chat-error">{error}</div>}
      {voiceError && <div className="cs-chat-error">{voiceError}</div>}
      {voiceSending && <div className="cs-chat-voice-sending"><Icon name="mic" size={14} /> Отправка голосового…</div>}
      {uploading && <div className="cs-chat-voice-sending"><Icon name="paperclip" size={14} /> Загрузка файла…</div>}

      <form className="cs-chat-compose" onSubmit={send}>
        <input type="file" ref={fileInputRef} hidden multiple onChange={handleFileSelect} />
        {!editingMessage && clipboardFiles.length > 0 && (
          <div className="ms-attach-list" aria-label="Выбранные файлы">
            {clipboardFiles.map((file, index) => (
              <div className="ms-attach" key={index}>
                <Icon name="paperclip" size={16} />
                <span className="ms-attach-name">{file.name}</span>
                <span className="ms-attach-size">{formatSize(file.size)}</span>
                <button type="button" className="ms-attach-x" aria-label={`Убрать ${file.name}`} disabled={uploading}
                  onClick={() => setClipboardFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        <ComposerBanner
          editing={!!editingMessage}
          editError={editError}
          reply={replyTo ? { name: replyTo.senderId === user.id ? 'Вы' : nameOf(peer), preview: replyPreviewText(replyTo) } : null}
          onCancelEdit={finishEditing}
          onCancelReply={() => setReplyTo(null)}
        />

        {/* MediaPicker — выезжает вверх над формой */}
        {pickerTab && (
          <MediaPicker
            tab={pickerTab}
            onTabChange={setPickerTab}
            mediaEnabled={!editingMessage}
            onPickEmoji={(em) => setText((t) => t + em)}
            onPickGif={(gif) => sendGif(gif.url)}
            onClose={() => setPickerTab(null)}
          />
        )}

        {/* Бар записи голосового */}
        {recording ? (
          <div className="cs-rec-bar">
            <button type="button" className="cs-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
              <Icon name="trash" size={20} />
            </button>
            <div className="cs-rec-info">
              <span className="cs-rec-dot" />
              Запись… {fmtRec(recordSeconds)}
            </div>
            <button type="button" className="cs-comp-send" title="Отправить голосовое" onClick={sendRecording}>
              <Icon name="send" size={20} />
            </button>
          </div>
        ) : (
          /* Обычная строка ввода */
          <div className="cs-comp-row">
            <button
              type="button"
              className="cs-comp-attach"
              title="Прикрепить файл"
              disabled={uploading || voiceSending || !!editingMessage}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="paperclip" size={20} />
            </button>
            <div className={cx('cs-comp-field', multiline && 'multiline')}>
              <textarea
                ref={textareaRef}
                value={text}
                rows={1}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && editingMessage) {
                    e.preventDefault()
                    finishEditing()
                    return
                  }
                  if (e.key === 'Escape' && replyTo) {
                    e.preventDefault()
                    setReplyTo(null)
                    return
                  }
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send(e as unknown as FormEvent)
                  }
                }}
                placeholder={editingMessage ? 'Измените сообщение…' : 'Написать сообщение…'}
                autoFocus={open}
              />
              <button
                type="button"
                className="cs-comp-emoji"
                title="Эмодзи, GIF и стикеры"
                data-picker-toggle
                onClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
              >
                <Icon name="smile" size={20} />
              </button>
            </div>
            <button
              type={canSubmit ? 'submit' : 'button'}
              className="cs-comp-send"
              // Не отдаём кнопке фокус в режиме отправки: иначе поле теряет его ещё до
              // сабмита и Android прячет клавиатуру (см. composerFocus). В режиме записи
              // не трогаем — там свой обработчик.
              onMouseDown={canSubmit ? keepFocusOnMouseDown : undefined}
              disabled={voiceSending || uploading || editingBusy || (!!editingMessage && !canSubmit)}
              title={editingMessage ? 'Сохранить изменения' : canSubmit ? 'Отправить' : 'Записать голосовое'}
              onClick={editingMessage || canSubmit ? undefined : startRecording}
            >
              <Icon name={editingMessage || canSubmit ? 'send' : 'mic'} size={20} />
            </button>
          </div>
        )}
      </form>
        </ChatFileDropZone>
        </div>

        {open && (
          <aside
            className="cs-chat-materials"
            aria-label="Материалы чата"
            aria-hidden={activeSection === 'chat'}
            inert={activeSection === 'chat'}
          >
            <div className="cs-chat-materials-inner">
              {pinnedMsgs.length > 0 && (
                <div className="cs-chat-pinned">
                  <div className="cs-chat-pinned-title">
                    <Icon name="pin" size={14} /> Закреплённые
                  </div>
                  {pinnedMsgs.map((message) => (
                    <div className="cs-chat-pinned-item" key={message.id}>
                      <button
                        type="button"
                        className="cs-chat-pinned-body"
                        title="Перейти к сообщению"
                        onClick={() => openPinnedMessage(message.id)}
                      >
                        <span className="cs-chat-pinned-text">
                          {message.content
                            ? message.content
                            : message.attachmentName
                              ? `📎 ${message.attachmentName}`
                              : 'Вложение'}
                        </span>
                        <span className="cs-chat-pinned-meta">
                          {nameOf(message.senderId === user.id ? user : peer)} · {formatTime(message.createdAt)}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="cs-chat-pinned-unpin"
                        title="Открепить"
                        aria-label="Открепить сообщение"
                        onClick={() => void togglePin(message)}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <ChatMediaGallery
                conversationKey={`call-dm:${peer.id}`}
                items={messages.filter(hasChatMedia)}
                loadAll={loadAllMedia}
                token={token}
                activeTab={galleryTab}
                onTabChange={changeGalleryTab}
              />
            </div>
          </aside>
        )}
      </div>
      {menuFor && (
        <>
          <div
            className="ms-ctx-backdrop cs-chat-actions-backdrop"
            onClick={() => setMenuFor(null)}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenuFor(null)
            }}
          />
          <div
            className="ms-ctx cs-chat-actions-menu"
            style={{ left: menuFor.x, top: menuFor.y }}
            role="menu"
            aria-label="Действия сообщения"
          >
            <div className="ms-ctx-reactions" aria-label="Быстрые реакции">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  type="button"
                  className={
                    menuFor.message.reactions?.some((reaction) => reaction.emoji === emoji && reaction.mine)
                      ? 'mine'
                      : ''
                  }
                  key={emoji}
                  title={`Реакция ${emoji}`}
                  onClick={() => void toggleReaction(menuFor.message, emoji)}
                >
                  <EmojiImg em={emoji} />
                </button>
              ))}
            </div>
            <div className="ms-ctx-divider" />
            {!!menuFor.message.content && (
              <button
                type="button"
                onClick={() => {
                  const content = menuFor.message.content
                  setMenuFor(null)
                  void copyText(content)
                }}
              >
                <Icon name="copy" size={16} /> Копировать
              </button>
            )}
            <button type="button" onClick={() => beginReply(menuFor.message)}>
              <Icon name="reply" size={16} /> Ответить
            </button>
            {menuFor.message.senderId === user.id && !!menuFor.message.content && (
              <button type="button" onClick={() => beginEdit(menuFor.message)}>
                <Icon name="edit" size={16} /> Изменить
              </button>
            )}
            <button type="button" onClick={() => void togglePin(menuFor.message)}>
              <Icon name="pin" size={16} /> {menuFor.message.pinned ? 'Открепить' : 'Закрепить'}
            </button>
            {menuFor.message.senderId === user.id && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const message = menuFor.message
                  setMenuFor(null)
                  void removeMessage(message)
                }}
              >
                <Icon name="trash" size={16} /> Удалить
              </button>
            )}
          </div>
        </>
      )}
    </section>
  )
}

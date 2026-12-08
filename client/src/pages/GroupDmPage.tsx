import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { keepFocusOnMouseDown, refocusComposer } from '../lib/composerFocus'
import PageShell from '../components/ui/PageShell'
import { confirmDialog, notifyDialog, reportErrorDialog } from '../components/ui/Dialogs'
import Avatar from '../components/ui/Avatar'
import ExpandableAvatar from '../components/ui/ExpandableAvatar'
import ChatImage from '../components/ui/ChatImage'
import { ProfileAvatar, ProfileName, useUserProfile } from '../components/ui/UserProfile'
import VoiceMessage from '../components/VoiceMessage'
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
import Modal from '../components/ui/Modal'
import { api, fileUrl } from '../lib/net/api'
import { isVisualAttachment } from '../lib/messagePreview'
import { downscaleImage } from '../lib/image'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_MB, MAX_IMAGE_UPLOAD_BYTES, imageTooLargeMessage } from '../lib/uploadLimits'
import { formatDayLabel, formatSize, formatTime, isGifOnly, isStickerOnly, isEmojiOnly, renderContent } from '../lib/format'
import { copyText, cx } from '../lib/ui'
import { downloadFile } from '../lib/download'
import {
  applyGroupMessageUpdate,
  applyGroupReactionUpdate,
  mergeGroupMessage,
  replyPreviewText,
} from '../lib/groupDmMessages'
import { useAppCtx } from '../app/AppContext'
import { useVoiceCtx } from '../app/VoiceProvider'
import CallJoinBanner from '../components/chat/CallJoinBanner'
import { type Attachment, type DMReactionSummary, type GroupDm, type GroupDmMessage, useAppActions, useGroups, usePresence } from '../app/AppData'
import { useIsMobile } from '../hooks/useIsMobile'
import { QUICK_REACTIONS } from '../lib/reactions'
import MessagesSidebar from './MessagesSidebar'
import './messages.css'

const MAX_GROUP_ATTACHMENTS = 10

export default function GroupDmPage() {
  const { groupId = '' } = useParams()
  const { token, user } = useAppCtx()
  const voice = useVoiceCtx()
  const {
    socket,
    sendGroupDm,
    editGroupDm,
    deleteGroupDm,
    markGroupDmRead,
    setActiveGroupDm,
    notifyGroupDmTyping,
  } = useAppActions()
  const { groupDms, reloadGroupDms } = useGroups()
  const { friends, nameOf, online } = usePresence()
  const nav = useNavigate()
  const { openUserProfile } = useUserProfile()
  const isMobile = useIsMobile()
  const [fallbackGroup, setFallbackGroup] = useState<GroupDm | null>(null)
  const [groupChecked, setGroupChecked] = useState(false)
  const group = groupDms.find((item) => item.id === groupId) || fallbackGroup
  const [messages, setMessages] = useState<GroupDmMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [pendingFiles, setPendingFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(false)
  // Открытая вкладка поповера композера (эмодзи/гифки/стикеры); null — закрыт
  const [pickerTab, setPickerTab] = useState<MediaTab | null>(null)
  const [sendError, setSendError] = useState('')
  const [replyTo, setReplyTo] = useState<GroupDmMessage | null>(null)
  const [editingMessage, setEditingMessage] = useState<GroupDmMessage | null>(null)
  const [editingBusy, setEditingBusy] = useState(false)
  const [editError, setEditError] = useState('')
  const [menuFor, setMenuFor] = useState<{ msg: GroupDmMessage; x: number; y: number } | null>(null)
  const [copyAction, setCopyAction] = useState<{ messageId: string; text: string; label: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const draftBeforeEditRef = useRef('')
  const listRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const historyScrollRef = useRef<HistoryScrollAnchor | null>(null)
  const activeGroupRef = useRef(groupId)
  activeGroupRef.current = groupId
  // Кто сейчас печатает в этой группе: userId -> отображаемое имя. Событие эфемерное,
  // поэтому имя приходит вместе с ним, а запись сама гаснет по таймеру.
  const [typingNames, setTypingNames] = useState<Record<string, string>>({})
  const typingTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  // Был ли разрыв сокета — чтобы догрузить пропущенное только после реального реконнекта.
  const reconnectRef = useRef(false)
  const catchUpAbortRef = useRef<AbortController | null>(null)
  const loadOlderAbortRef = useRef<AbortController | null>(null)

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [addMembersOpen, setAddMembersOpen] = useState(false)
  // Мобильная шторка «Сведения» (участники, настройки, выход) — открывается тапом по шапке
  const [infoOpen, setInfoOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editAvatarUrl, setEditAvatarUrl] = useState<string | null>(null)
  const [selectedFriends, setSelectedFriends] = useState<string[]>([])
  const [isUpdating, setIsUpdating] = useState(false)
  const groupAvatarRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    setGroupChecked(false)
    void api
      .listGroupDms(token, controller.signal)
      .then((result) => {
        if (!cancelled) setFallbackGroup((result.groups || []).find((item: GroupDm) => item.id === groupId) || null)
      })
      .catch(() => {})
      .finally(() => !cancelled && setGroupChecked(true))
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [groupId, token])

  useEffect(() => {
    if (!groupId) return
    let cancelled = false
    const controller = new AbortController()
    setActiveGroupDm(groupId)
    markGroupDmRead(groupId)
    setMessages([])
    setLoading(true)
    setError('')
    api
      .getGroupDmMessages(groupId, token, undefined, 50, controller.signal)
      .then((result) => {
        if (cancelled) return
        setMessages(result.messages || [])
        setHasMore(!!result.hasMore)
        setNextCursor(result.nextCursor || null)
      })
      .catch((error) => {
        if (cancelled || (error instanceof DOMException && error.name === 'AbortError')) return
        setError('Не удалось загрузить групповой чат')
      })
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
      controller.abort()
      setActiveGroupDm(null)
    }
  }, [groupId, token, markGroupDmRead, setActiveGroupDm])

  useEffect(() => {
    if (!socket) return
    function onMessage(message: GroupDmMessage) {
      if (message.groupId !== groupId) return
      setMessages((prev) => mergeGroupMessage(prev, message))
      if (message.senderId !== user.id) markGroupDmRead(groupId)
    }
    function onUpdate(payload: { groupId?: string }) {
      if (payload?.groupId === groupId) void reloadGroupDms()
    }
    function onMessageUpdated(message: GroupDmMessage) {
      if (message.groupId !== groupId) return
      setMessages((prev) => applyGroupMessageUpdate(prev, message))
    }
    function onReactionsUpdated(payload: { messageId: string; reactions: DMReactionSummary[] }) {
      setMessages((prev) => applyGroupReactionUpdate(prev, payload.messageId, payload.reactions))
    }
    // Догрузка пропущенного после реконнекта: socket.io не буферизует события за время разрыва,
    // поэтому сообщения, пришедшие пока сокета не было, в live-ленту не попадают. Перечитываем
    // последнюю страницу и вливаем недостающее по id.
    async function catchUp() {
      catchUpAbortRef.current?.abort()
      const controller = new AbortController()
      catchUpAbortRef.current = controller
      try {
        const result = await api.getGroupDmMessages(groupId, token, undefined, 50, controller.signal)
        const fresh = (result.messages || []) as GroupDmMessage[]
        if (activeGroupRef.current !== groupId) return
        setMessages((prev) => {
          const prevIds = new Set(prev.map((m) => m.id))
          const missing = fresh.filter((m) => !prevIds.has(m.id))
          if (missing.length === 0) return prev
          const merged = [...prev, ...missing]
          merged.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
          return merged
        })
        markGroupDmRead(groupId)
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
    function onTyping(payload: { groupId: string; userId: string; name: string }) {
      if (payload.groupId !== groupId || payload.userId === user.id) return
      setTypingNames((prev) => ({ ...prev, [payload.userId]: payload.name }))
      clearTimeout(typingTimers.current[payload.userId])
      typingTimers.current[payload.userId] = setTimeout(() => {
        delete typingTimers.current[payload.userId]
        setTypingNames((prev) => {
          if (!(payload.userId in prev)) return prev
          const next = { ...prev }
          delete next[payload.userId]
          return next
        })
      }, 4000)
    }
    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('group_dm_message', onMessage)
    socket.on('group_dm_message_updated', onMessageUpdated)
    socket.on('group_dm_reactions_updated', onReactionsUpdated)
    socket.on('group_dm_update', onUpdate)
    socket.on('group_dm_typing', onTyping)
    return () => {
      catchUpAbortRef.current?.abort()
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('group_dm_message', onMessage)
      socket.off('group_dm_message_updated', onMessageUpdated)
      socket.off('group_dm_reactions_updated', onReactionsUpdated)
      socket.off('group_dm_update', onUpdate)
      socket.off('group_dm_typing', onTyping)
      for (const timer of Object.values(typingTimers.current)) clearTimeout(timer)
      typingTimers.current = {}
      setTypingNames({})
    }
  }, [socket, groupId, token, user.id, markGroupDmRead, reloadGroupDms])

  useEffect(() => {
    if (loading) return
    pinChatToBottomDuringLayout(listRef.current, 5000)
  }, [loading, isMobile])

  useLayoutEffect(() => {
    restoreHistoryScroll(listRef.current, historyScrollRef.current)
    historyScrollRef.current = null
  }, [messages])

  useLayoutEffect(() => {
    if (isMobile && pickerTab) pinChatToBottomDuringLayout(listRef.current)
  }, [isMobile, pickerTab])

  async function loadOlder() {
    if (loading || loadingOlder || !hasMore || !nextCursor) return
    setLoadingOlder(true)
    loadOlderAbortRef.current?.abort()
    const controller = new AbortController()
    loadOlderAbortRef.current = controller
    try {
      const result = await api.getGroupDmMessages(groupId, token, nextCursor, 50, controller.signal)
      if (activeGroupRef.current !== groupId) return
      historyScrollRef.current = captureHistoryScroll(listRef.current)
      setMessages((prev) => {
        const known = new Set(prev.map((message) => message.id))
        return [...(result.messages || []).filter((message: GroupDmMessage) => !known.has(message.id)), ...prev]
      })
      setHasMore(!!result.hasMore)
      setNextCursor(result.nextCursor || null)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        setError('Не удалось загрузить старые сообщения')
      }
    } finally {
      setLoadingOlder(false)
    }
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0 || uploading) return
    const available = MAX_GROUP_ATTACHMENTS - pendingFiles.length
    if (available <= 0) {
      setSendError(`Можно отправить не больше ${MAX_GROUP_ATTACHMENTS} файлов за раз`)
      return
    }
    const selected = files.slice(0, available)
    // Заведомо большие файлы отсекаем до заливки — сервер их всё равно отклонит 413.
    const withinLimit = selected.filter((file) => file.size <= MAX_ATTACHMENT_BYTES)
    const tooLarge = selected.length - withinLimit.length
    const uploaded: Attachment[] = []
    let failed = 0
    setUploading(true)
    setSendError('')
    try {
      for (const file of withinLimit) {
        try {
          uploaded.push(await api.uploadFile(await downscaleImage(file), token))
        } catch {
          failed += 1
        }
      }
      if (uploaded.length > 0) setPendingFiles((current) => [...current, ...uploaded])
      const skipped = files.length - selected.length
      if (failed || tooLarge || skipped) {
        const parts = []
        if (failed) parts.push(`Не удалось загрузить: ${failed}`)
        if (tooLarge) parts.push(`Больше ${MAX_ATTACHMENT_MB} МБ: ${tooLarge}`)
        if (skipped) parts.push(`Лимит — ${MAX_GROUP_ATTACHMENTS} файлов`)
        setSendError(parts.join('. '))
      }
    } finally {
      setUploading(false)
    }
  }

  function handleFilePick(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    void uploadFiles(files)
  }

  async function deliver(openText: string, file: Attachment | null, selectedReply: GroupDmMessage | null) {
    if ((!openText && !file) || !group) return
    const clientId = `groupdm:${crypto.randomUUID()}`
    const optimistic: GroupDmMessage = {
      id: `pending:${clientId}`,
      clientId,
      replyToId: selectedReply?.id ?? null,
      replyTo: selectedReply
        ? {
            id: selectedReply.id,
            content: selectedReply.content,
            senderId: selectedReply.senderId,
            attachmentUrl: selectedReply.attachmentUrl,
            attachmentName: selectedReply.attachmentName,
            attachmentType: selectedReply.attachmentType,
            editedAt: selectedReply.editedAt,
            deletedAt: selectedReply.deletedAt,
            sender: selectedReply.sender,
          }
        : null,
      groupId,
      senderId: user.id,
      content: openText,
      createdAt: new Date().toISOString(),
      attachmentUrl: file?.url ?? null,
      attachmentName: file?.name ?? null,
      attachmentType: file?.type ?? null,
      attachmentSize: file?.size ?? null,
      delivery: 'sending',
      sender: { id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl },
    }
    setMessages((prev) => [...prev, optimistic])
    setSendError('')
    requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }))
    try {
      const delivered = await sendGroupDm(groupId, openText, file || undefined, clientId, selectedReply?.id)
      if (activeGroupRef.current === groupId) setMessages((prev) => mergeGroupMessage(prev, delivered))
    } catch (reason) {
      setMessages((prev) =>
        prev.map((message) =>
          message.clientId === clientId ? { ...message, delivery: 'error' as const } : message
        )
      )
      setSendError(reason instanceof Error ? reason.message : 'Не удалось отправить сообщение')
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    if (editingMessage) {
      await saveEditedMessage()
      return
    }
    const openText = text.trim()
    const files = pendingFiles
    if (!openText && files.length === 0) return
    const selectedReply = replyTo
    setText('')
    setPendingFiles([])
    setReplyTo(null)
    refocusComposer(textareaRef.current)
    if (files.length > 0) {
      files.forEach((file, index) => {
        void deliver(index === 0 ? openText : '', file, index === 0 ? selectedReply : null)
      })
    } else {
      await deliver(openText, null, selectedReply)
    }
  }

  // Гифка/стикер из пикера уезжает сразу отдельным сообщением: в тексте только URL,
  // получатели рендерят его инлайн-анимацией (см. renderContent в lib/format).
  function sendGif(url: string) {
    setPickerTab(null)
    const selectedReply = replyTo
    setReplyTo(null)
    void deliver(url, null, selectedReply)
  }

  function showMessageMenu(message: GroupDmMessage, clientX: number, clientY: number) {
    if (message.delivery === 'sending' || message.delivery === 'error' || message.deletedAt) return
    const width = 238
    const height = 250
    setCopyAction(null)
    setMenuFor({
      msg: message,
      x: Math.max(8, Math.min(clientX, window.innerWidth - width)),
      y: Math.max(8, Math.min(clientY, window.innerHeight - height)),
    })
  }

  function openMessageMenu(event: MouseEvent<HTMLElement>, message: GroupDmMessage) {
    // «Хвост» тапа по пикеру гифок (мобилка) — см. mediaPickerRecentlyUsed
    if (mediaPickerRecentlyUsed()) return
    if ((event.target as HTMLElement).closest('a, img, audio, button')) return
    if (window.getSelection()?.toString()) return
    event.preventDefault()
    showMessageMenu(message, event.clientX, event.clientY)
  }

  function showCopyAction(event: MouseEvent<HTMLElement>, message: GroupDmMessage) {
    if (!message.content || message.deletedAt) return
    const target = event.target as HTMLElement
    if (target.closest('button, input, textarea, audio, video')) return
    const link = target.closest<HTMLAnchorElement>('a[href]')
    const selection = window.getSelection()?.toString().trim() || ''
    if (selection) {
      setCopyAction(null)
      return
    }
    if (!link) return
    setMenuFor(null)
    setCopyAction({
      messageId: message.id,
      text: link.href,
      label: 'Копировать ссылку',
    })
  }

  async function runCopyAction() {
    const action = copyAction
    if (!action) return
    await copyText(action.text)
    // Скопировали — подсказку сразу убираем: это разовое действие, а не режим.
    setCopyAction((current) => (current && current.messageId === action.messageId && current.text === action.text ? null : current))
  }

  function openSideMenu(event: MouseEvent<HTMLButtonElement>, message: GroupDmMessage) {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    showMessageMenu(message, rect.left, rect.bottom + 4)
  }

  function beginReply(message: GroupDmMessage) {
    if (message.deletedAt || message.delivery === 'sending' || message.delivery === 'error') return
    if (editingMessage) cancelEditing()
    setReplyTo(message)
    setMenuFor(null)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function cancelEditing() {
    setEditingMessage(null)
    setEditingBusy(false)
    setEditError('')
    setText(draftBeforeEditRef.current)
    draftBeforeEditRef.current = ''
  }

  function beginEdit(message: GroupDmMessage) {
    if (message.senderId !== user.id || message.deletedAt || !message.content) return
    draftBeforeEditRef.current = text
    setReplyTo(null)
    setEditingMessage(message)
    setEditError('')
    setText(message.content)
    setMenuFor(null)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  async function saveEditedMessage() {
    if (!editingMessage || editingBusy) return
    const nextText = text.trim()
    if (!nextText || nextText === editingMessage.content.trim()) return
    setEditingBusy(true)
    setEditError('')
    try {
      const updated = await editGroupDm(editingMessage.id, nextText)
      setMessages((prev) => applyGroupMessageUpdate(prev, updated))
      cancelEditing()
    } catch (reason) {
      setEditingBusy(false)
      setEditError(reason instanceof Error ? reason.message : 'Не удалось изменить сообщение')
    }
  }

  async function removeGroupMessage(message: GroupDmMessage) {
    if (message.senderId !== user.id || message.deletedAt) return
    if (!(await confirmDialog({ title: 'Удалить это сообщение для всех участников?', confirmLabel: 'Удалить', danger: true }))) return
    try {
      const updated = await deleteGroupDm(message.id)
      setMessages((prev) => applyGroupMessageUpdate(prev, updated))
      if (editingMessage?.id === message.id) cancelEditing()
      if (replyTo?.id === message.id) setReplyTo(null)
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось удалить сообщение')
    }
  }

  async function toggleGroupReaction(message: GroupDmMessage, emoji: string) {
    setMenuFor(null)
    if (!socket?.connected) {
      notifyDialog('Нет соединения с сервером')
      return
    }
    try {
      const result = await new Promise<{ messageId: string; reactions: DMReactionSummary[] }>((resolve, reject) => {
        socket.timeout(10_000).emit(
          'group_dm_reaction_toggle',
          { messageId: message.id, emoji },
          (timeoutError: Error | null, response?: { ok: boolean; error?: string; messageId?: string; reactions?: DMReactionSummary[] }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил реакцию'))
            if (!response?.ok || !response.messageId || !response.reactions)
              return reject(new Error(response?.error || 'Не удалось изменить реакцию'))
            resolve({ messageId: response.messageId, reactions: response.reactions })
          }
        )
      })
      setMessages((prev) => applyGroupReactionUpdate(prev, result.messageId, result.reactions))
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось изменить реакцию')
    }
  }

  async function toggleGroupPin(message: GroupDmMessage) {
    setMenuFor(null)
    if (!socket?.connected) {
      notifyDialog('Нет соединения с сервером')
      return
    }
    try {
      const updated = await new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(10_000).emit(
          'group_dm_pin_toggle',
          { messageId: message.id },
          (timeoutError: Error | null, response?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил закрепление'))
            if (!response?.ok || !response.message)
              return reject(new Error(response?.error || 'Не удалось изменить закрепление'))
            resolve(response.message)
          }
        )
      })
      setMessages((prev) => applyGroupMessageUpdate(prev, updated))
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось изменить закрепление')
    }
  }

  function scrollToMessage(messageId: string) {
    document.querySelector<HTMLElement>(`[data-group-mid="${CSS.escape(messageId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  async function leave() {
    if (!group) return
    if (!(await confirmDialog({ title: 'Выйти из группы?', message: group.name, confirmLabel: 'Выйти' }))) return
    try {
      await api.leaveGroupDm(group.id, token)
      void reloadGroupDms()
      void nav('/messages', { state: { tab: 'groups' } })
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось выйти из группы')
    }
  }

  async function handleUpdateGroup(e: FormEvent) {
    e.preventDefault()
    if (!group) return
    setIsUpdating(true)
    try {
      await api.updateGroupDm(group.id, { name: editName, avatarUrl: editAvatarUrl }, token)
      setSettingsOpen(false)
      void reloadGroupDms()
    } catch (err) {
      reportErrorDialog(err)
    } finally {
      setIsUpdating(false)
    }
  }

  async function handleAddMembers() {
    if (!group || selectedFriends.length === 0) return
    setIsUpdating(true)
    try {
      await api.addGroupDmMembers(group.id, selectedFriends, token)
      await reloadGroupDms()
      setAddMembersOpen(false)
      setSelectedFriends([])
    } catch (err) {
      reportErrorDialog(err)
    } finally {
      setIsUpdating(false)
    }
  }

  async function handleRemoveMember(userId: string) {
    if (!group) return
    if (!(await confirmDialog({ title: 'Удалить участника?', confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.removeGroupDmMember(group.id, userId, token)
      void reloadGroupDms()
    } catch (err) {
      reportErrorDialog(err)
    }
  }

  async function handleDeleteGroup() {
    if (!group) return
    if (!(await confirmDialog({ title: 'Удалить группу навсегда?', message: group.name, confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.deleteGroupDm(group.id, token)
      void reloadGroupDms()
      void nav('/messages', { state: { tab: 'groups' } })
    } catch (reason) {
      notifyDialog(reason instanceof Error ? reason.message : 'Не удалось удалить группу')
    }
  }

  async function uploadGroupAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      notifyDialog(imageTooLargeMessage)
      return
    }
    try {
      setIsUpdating(true)
      const res = await api.uploadFile(file, token)
      setEditAvatarUrl(res.url)
    } catch {
      notifyDialog('Не удалось загрузить аватар')
    } finally {
      setIsUpdating(false)
    }
  }

  if (!group && groupChecked) {
    return (
      <PageShell sidebar={isMobile ? undefined : <MessagesSidebar />} centerClassName="ms-center">
        <div className="ms-empty">Групповой чат не найден или вы больше не участник.</div>
      </PageShell>
    )
  }

  const membersMap = new Map<string, { username: string; displayName?: string | null }>()
  if (user) {
    membersMap.set(user.id, { username: user.username, displayName: user.displayName })
  }
  if (group && group.members) {
    group.members.forEach((m) => {
      membersMap.set(m.id, { username: m.username, displayName: m.displayName })
    })
  }
  messages.forEach((msg) => {
    if (msg.sender) {
      membersMap.set(msg.sender.id, { username: msg.sender.username, displayName: msg.sender.displayName })
    }
  })

  const items: ReactNode[] = []
  let lastDay = ''
  for (const message of messages) {
    const day = formatDayLabel(message.createdAt)
    if (day !== lastDay) {
      items.push(<div className="ms-day" key={`day-${message.id}`}>{day}</div>)
      lastDay = day
    }
    const own = message.senderId === user.id
    const image = message.attachmentUrl && (message.attachmentType || '').startsWith('image')
    const audio = message.attachmentUrl && (message.attachmentType || '').startsWith('audio')
    // Время и состояние отправки. Без реакций стоят прямо в строке текста; когда реакции
    // есть — переезжают в подвал пузыря, чтобы реакции и время делили одну строку.
    const meta = (
      <>
        <span className="gdm-time">{formatTime(message.createdAt)}</span>
        {own && message.delivery === 'sending' && <Icon name="clock" size={12} />}
        {own && message.delivery === 'error' && <Icon name="retry" size={12} />}
      </>
    )
    // Реакции — внутри пузыря, а не отдельной пилюлей под ним.
    const reactions = !message.deletedAt && message.reactions?.length ? message.reactions : undefined
    items.push(
      <div className={cx('gdm-row', own && 'own', message.pinned && 'pinned')} key={message.id} data-group-mid={message.id}>
        {!own && <ProfileAvatar user={message.sender} size={32} online={online.has(message.senderId)} />}
        {own && !message.deletedAt && message.delivery !== 'sending' && message.delivery !== 'error' && (
          <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => openSideMenu(event, message)}>⋯</button>
        )}
        <div className="gdm-message">
          {!own && <ProfileName user={message.sender} className="gdm-author" />}
          {copyAction?.messageId === message.id && (
            <button
              type="button"
              className="ms-copy-action"
              onClick={() => void runCopyAction()}
            >
              <Icon name="copy" size={14} />
              {copyAction.label}
            </button>
          )}
          <div
            className={cx(
              'gdm-bubble',
              message.deletedAt && 'deleted',
              !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content && isGifOnly(message.content) && 'media-only',
              // Стикер компактнее гифки — пузырь не растягивается на мобильную ширину
              !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content && isStickerOnly(message.content) && 'sticker-only',
              !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content && isEmojiOnly(message.content) && 'emoji-only',
              // Картинка/видео — от пузыря только тонкий контур (как в личке)
              !message.deletedAt && isVisualAttachment(message) && 'slim'
            )}
            onClick={(event) => openMessageMenu(event, message)}
            onMouseUp={(event) => showCopyAction(event, message)}
            onDoubleClick={(event) => {
              if (!window.getSelection()?.toString()) beginReply(message)
              else event.preventDefault()
            }}
            onContextMenu={(event) => openMessageMenu(event, message)}
          >
            {!message.deletedAt && message.replyTo && (
              <ReplyQuote
                name={nameOf(message.replyTo.sender)}
                preview={replyPreviewText(message.replyTo)}
                onClick={() => scrollToMessage(message.replyTo!.id)}
              />
            )}
            {message.deletedAt ? (
              <span className="ms-deleted-text">Сообщение удалено</span>
            ) : (
              <>
                {message.content && (
                  <MessageText
                    text={message.content}
                    own={own}
                    render={(value) => renderContent(value, membersMap, undefined, undefined, undefined, token)}
                  />
                )}
                {message.attachmentUrl && (image ? (
                  <ChatImage src={fileUrl(message.attachmentUrl)} alt={message.attachmentName || 'Изображение'} />
                ) : audio ? (
                  <VoiceMessage src={fileUrl(message.attachmentUrl)} />
                ) : (
                  <a
                    className="ms-file"
                    href={fileUrl(message.attachmentUrl)}
                    download={message.attachmentName || 'файл'}
                    target="_blank"
                    rel="noreferrer"
                    title={`Скачать ${message.attachmentName || 'файл'}`}
                    onClick={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      void downloadFile(fileUrl(message.attachmentUrl!), message.attachmentName || 'файл')
                    }}
                    onMouseUp={(event) => event.stopPropagation()}
                  >
                    <Icon name="download" size={15} /> {message.attachmentName || 'файл'}
                  </a>
                ))}
              </>
            )}
            {message.editedAt && !message.deletedAt && <span className="ms-edited">изменено</span>}
            {message.pinned && !message.deletedAt && <span className="gdm-pinned" title="Закреплено"><Icon name="pin" size={11} /></span>}
            {reactions ? (
              <div className="gdm-bubble-foot">
                <MessageReactions
                  reactions={reactions}
                  onToggle={(emoji) => void toggleGroupReaction(message, emoji)}
                />
                {meta}
              </div>
            ) : (
              meta
            )}
          </div>
        </div>
        {!own && !message.deletedAt && message.delivery !== 'sending' && message.delivery !== 'error' && (
          <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => openSideMenu(event, message)}>⋯</button>
        )}
      </div>
    )
  }

  const isOwner = group?.ownerId === user.id

  async function loadAllMedia(): Promise<ChatMediaItem[]> {
    const media: GroupDmMessage[] = []
    let cursor: string | null = null
    let more = true

    while (more) {
      const page = await api.getGroupDmMessages(groupId, token, cursor || undefined, 100)
      const pageMessages = (page.messages || []) as GroupDmMessage[]
      media.push(...pageMessages.filter(hasChatMedia))
      more = !!page.hasMore
      cursor = page.nextCursor || null
      if (!cursor) break
    }

    return media
  }

  const right = group ? (
    <div>
      <div className="ms-info-head">
        <ExpandableAvatar name={group.name} url={group.avatarUrl} size={64} />
        <div className="ms-info-name">{group.name}</div>
        <div className="ms-info-status">{group.members.length} участников</div>
        {isOwner && (
          <button className="gdm-action-btn" style={{ marginTop: 8, padding: '6px 12px', background: 'var(--surface-2)', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }} onClick={() => {
            setEditName(group.name)
            setEditAvatarUrl(group.avatarUrl || null)
            setSettingsOpen(true)
          }}>
            <Icon name="gear" size={16} />
            <span>Настройки</span>
          </button>
        )}
      </div>
      <div className="ms-info-sec" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>Участники</span>
        {isOwner && group.members.length < 10 && (
          <button className="ms-icon-btn" title="Добавить" onClick={() => {
            setSelectedFriends([])
            setAddMembersOpen(true)
          }}><Icon name="user-plus" size={16} /></button>
        )}
      </div>
      <div className="gdm-members">
        {group.members.map((member) => (
          <div className="gdm-member" key={member.id} style={{ display: 'flex', alignItems: 'center' }}>
            <button
              type="button"
              className="gdm-member-profile"
              onClick={() => openUserProfile(member)}
              aria-label={`Открыть профиль ${nameOf(member)}`}
            >
              <Avatar name={nameOf(member)} url={member.avatarUrl} size={32} online={online.has(member.id)} />
              <span style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>{nameOf(member)}</span>
              {member.id === group.ownerId && <small>создатель</small>}
            </button>
            {isOwner && member.id !== user.id && (
              <button className="ms-icon-btn" onClick={() => handleRemoveMember(member.id)} title="Удалить">
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="ms-info-sec">Шифрование</div>
      <p className="ms-info-note">
        В групповом чате нет сквозного шифрования. Сообщения и файлы хранятся на сервере
        зашифрованными, но ключ хранится там же — значит, расшифровать их сервер может.
        В личной переписке один на один текст шифруется на вашем устройстве, и серверу
        он недоступен.
      </p>
      <button className="gdm-leave" onClick={() => void leave()}>Выйти из группы</button>
      {isOwner && <button className="gdm-leave" style={{ color: 'var(--red)', marginTop: 8 }} onClick={() => void handleDeleteGroup()}>Удалить группу</button>}
      <div className="ms-info-sec">Материалы чата</div>
      <ChatMediaGallery
        conversationKey={`group:${groupId}`}
        items={messages.filter(hasChatMedia)}
        loadAll={loadAllMedia}
        token={token}
      />
    </div>
  ) : null

  const typingList = Object.values(typingNames)
  const typingText =
    typingList.length === 0
      ? ''
      : typingList.length === 1
        ? `${typingList[0]} печатает…`
        : typingList.length === 2
          ? `${typingList[0]} и ${typingList[1]} печатают…`
          : 'Несколько человек печатают…'

  return (
    <PageShell sidebar={isMobile ? undefined : <MessagesSidebar />} right={isMobile ? undefined : right} className="ms-dlg-shell" centerClassName="ms-center">
      <ChatFileDropZone
        className="ms-dlg chat-enter"
        disabled={uploading || !!editingMessage}
        onFiles={(files) => void uploadFiles(files)}
        key={groupId}
      >
        <div className="ms-dlg-head">
          {isMobile && <button className="ms-back" onClick={() => nav('/messages')} aria-label="Назад"><Icon name="chevron-left" size={22} /></button>}
          {isMobile ? (
            <button type="button" className="ms-peer-avatar-btn" aria-label="Сведения о группе" onClick={() => setInfoOpen(true)}>
              <Avatar name={group?.name || 'Группа'} url={group?.avatarUrl} size={40} />
            </button>
          ) : (
            <Avatar name={group?.name || 'Группа'} url={group?.avatarUrl} size={40} />
          )}
          <div
            className="ms-dlg-meta"
            onClick={isMobile ? () => setInfoOpen(true) : undefined}
            style={isMobile ? { cursor: 'pointer' } : undefined}
          >
            <div className="ms-dlg-name">{group?.name || 'Групповой чат'}</div>
            <div className="ms-dlg-status">{group?.members.length || 0} участников</div>
          </div>
          {/* Честное состояние шифрования. В группе сквозного шифрования НЕТ: сервер
              хранит сообщения зашифрованными СВОИМ ключом и может их прочитать.
              Значок обязателен именно здесь, потому что на том же месте в личке
              один на один стоит замок «шифрование активно» — без пометки человек
              переносит ожидание оттуда сюда. Подробности — в сведениях о группе:
              всплывающей подсказки на телефоне не бывает. */}
          <span
            className="ms-e2e server-only"
            title="Сквозного шифрования в группе нет: сервер хранит сообщения зашифрованными своим ключом и может их прочитать"
            aria-label="Сквозного шифрования в группе нет: сервер хранит сообщения зашифрованными своим ключом и может их прочитать"
          >
            <Icon name="lock-open" size={14} />
          </span>
          {/* Звонок всей группе: сервер создаёт комнату сразу и зовёт всех участников
              одновременно, поэтому отказ одного не отменяет звонок для остальных. */}
          {group && group.members.length > 1 && (
            <button
              className="ms-icon-btn ms-action-call"
              title="Позвонить группе"
              aria-label={`Позвонить группе «${group.name}»`}
              onClick={() => voice.startGroupCall({ id: group.id, name: group.name, avatarUrl: group.avatarUrl })}
            >
              <Icon name="phone" size={18} />
            </button>
          )}
        </div>

        {group && <CallJoinBanner groupId={group.id} />}

        <div className="ms-scrollwrap">
          <div className="ms-msgs" ref={listRef} onScroll={(event) => { if (event.currentTarget.scrollTop < 100) void loadOlder() }} role="log" aria-live="polite" aria-relevant="additions">
            {(loading || loadingOlder) && <div className="ms-history-state">{loading ? 'Загрузка чата…' : 'Загрузка старых сообщений…'}</div>}
            {error && <div className="ms-history-state error">{error}</div>}
            {!loading && messages.length === 0 && !error && <div className="ms-empty">Напишите первое сообщение группе 👋</div>}
            {items}
            <div ref={bottomRef} />
          </div>
        </div>

        {typingText && <div className="ms-typing">{typingText}</div>}

        <form className="ms-composer" onSubmit={send}>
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
              {pendingFiles.map((file, index) => (
                <div className="ms-attach" key={`${file.url}:${index}`}>
                  {file.type.startsWith('image/') ? (
                    <img className="ms-attach-thumb" src={fileUrl(file.url)} alt="" />
                  ) : (
                    <Icon name="link" size={16} />
                  )}
                  <span className="ms-attach-name">{file.name}</span>
                  <span className="ms-attach-size">{formatSize(file.size)}</span>
                  <button
                    type="button"
                    className="ms-attach-x"
                    aria-label={`Убрать ${file.name}`}
                    onClick={() => setPendingFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {!editingMessage && uploading && <div className="ms-attach"><span className="ms-attach-load">Загрузка файлов…</span></div>}
          {sendError && <div className="ms-attach-err">{sendError}</div>}
          <div className="ms-comp-row">
            <input ref={fileRef} type="file" hidden multiple onChange={handleFilePick} />
            <button type="button" className="ms-comp-ic" title="Прикрепить файл" disabled={uploading || !!editingMessage} onClick={() => fileRef.current?.click()}>
              <Icon name="paperclip" size={20} />
            </button>
            <div className="ms-comp-field">
              <textarea
                ref={textareaRef}
                value={text}
                onChange={(event) => {
                  setText(event.target.value)
                  // При правке уже отправленного сообщения «печатает…» не шлём — событие
                  // означает новое сообщение, а его в этот момент никто не набирает.
                  if (event.target.value && !editingMessage) notifyGroupDmTyping(groupId)
                }}
                placeholder={`Сообщение в «${group?.name || 'группу'}»`}
                rows={1}
                maxLength={2000}
                // Мобилка: клавиатура сжимает экран — доматываем чат к последнему сообщению
                onFocus={() => {
                  if (isMobile) pinChatToBottomDuringLayout(listRef.current)
                }}
                onPointerDown={() => {
                  if (isMobile) pinChatToBottomDuringLayout(listRef.current)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && editingMessage) {
                    event.preventDefault()
                    cancelEditing()
                    return
                  }
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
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
              className="ms-send"
              type="submit"
              // Не отдаём кнопке фокус: иначе поле теряет его ещё до сабмита и Android
              // прячет клавиатуру после каждого сообщения (см. composerFocus).
              onMouseDown={keepFocusOnMouseDown}
              disabled={uploading || editingBusy || (editingMessage ? !text.trim() || text.trim() === editingMessage.content.trim() : !text.trim() && pendingFiles.length === 0)}
              title={editingMessage ? 'Сохранить изменения' : 'Отправить'}
            >
              <Icon name="send" size={20} />
            </button>
          </div>
        </form>
      </ChatFileDropZone>

      {isMobile && infoOpen && <MobileInfoSheet onClose={() => setInfoOpen(false)}>{right}</MobileInfoSheet>}

      {settingsOpen && group && (
        <Modal title="Настройки группы" onClose={() => setSettingsOpen(false)}>
          <form className="ms-settings-form" onSubmit={handleUpdateGroup} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <Avatar name={editName || group.name} url={editAvatarUrl} size={64} />
              <div>
                <input type="file" hidden accept="image/png, image/jpeg, image/webp" ref={groupAvatarRef} onChange={uploadGroupAvatar} />
                <button type="button" className="fr-btn" disabled={isUpdating} onClick={() => groupAvatarRef.current?.click()}>
                  Изменить аватар
                </button>
                {editAvatarUrl && (
                  <button type="button" className="fr-btn-ghost" style={{ marginLeft: 8 }} onClick={() => setEditAvatarUrl(null)}>
                    Удалить
                  </button>
                )}
              </div>
            </div>
            <div>
              <label style={{ display: 'block', marginBottom: 4, color: 'var(--text-muted)', fontSize: 12 }}>НАЗВАНИЕ</label>
              <input value={editName} onChange={e => setEditName(e.target.value)} required minLength={2} maxLength={50} style={{ width: '100%', padding: '8px 12px', background: 'var(--surface-inset)', border: '1px solid var(--line)', borderRadius: 8, color: 'var(--text)' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="fr-btn" onClick={() => setSettingsOpen(false)}>Отмена</button>
              <button type="submit" className="fr-btn-primary" disabled={isUpdating || editName.trim().length < 2}>Сохранить</button>
            </div>
          </form>
        </Modal>
      )}

      {addMembersOpen && group && (
        <Modal title="Добавить участников" onClose={() => setAddMembersOpen(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ maxHeight: 300, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {friends.filter(f => !group.members.some(m => m.id === f.id)).length === 0 ? (
                <div className="ms-empty">Нет друзей для добавления</div>
              ) : (
                friends.filter(f => !group.members.some(m => m.id === f.id)).map(f => (
                  <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', background: 'var(--surface-2)', borderRadius: 4 }}>
                    <input id={`group-member-${f.id}`} type="checkbox" checked={selectedFriends.includes(f.id)} onChange={(e) => {
                      if (e.target.checked) {
                        if (group.members.length + selectedFriends.length >= 10) {
                          notifyDialog('Максимум 10 участников')
                          return
                        }
                        setSelectedFriends(prev => [...prev, f.id])
                      } else {
                        setSelectedFriends(prev => prev.filter(id => id !== f.id))
                      }
                    }} />
                    <ProfileAvatar user={f} size={32} online={online.has(f.id)} />
                    <label htmlFor={`group-member-${f.id}`} style={{ flex: 1, cursor: 'pointer' }}>{nameOf(f)}</label>
                  </div>
                ))
              )}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
              <button type="button" className="fr-btn" onClick={() => setAddMembersOpen(false)}>Отмена</button>
              <button type="button" className="fr-btn-primary" disabled={isUpdating || selectedFriends.length === 0} onClick={handleAddMembers}>Добавить</button>
            </div>
          </div>
        </Modal>
      )}

      {menuFor && (
        <>
          <div
            className="ms-ctx-backdrop"
            onClick={() => setMenuFor(null)}
            onContextMenu={(event) => { event.preventDefault(); setMenuFor(null) }}
          />
          <div className="ms-ctx" style={{ left: menuFor.x, top: menuFor.y }} role="menu">
            <div className="ms-ctx-reactions" aria-label="Быстрые реакции">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  type="button"
                  className={menuFor.msg.reactions?.some((reaction) => reaction.emoji === emoji && reaction.mine) ? 'mine' : ''}
                  key={emoji}
                  onClick={() => void toggleGroupReaction(menuFor.msg, emoji)}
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
            <button type="button" onClick={() => beginReply(menuFor.msg)}>
              <Icon name="reply" size={16} /> Ответить
            </button>
            {menuFor.msg.senderId === user.id && !!menuFor.msg.content && (
              <button type="button" onClick={() => beginEdit(menuFor.msg)}>
                <Icon name="edit" size={16} /> Изменить
              </button>
            )}
            <button type="button" onClick={() => void toggleGroupPin(menuFor.msg)}>
              <Icon name="pin" size={16} /> {menuFor.msg.pinned ? 'Открепить' : 'Закрепить'}
            </button>
            {menuFor.msg.senderId === user.id && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const message = menuFor.msg
                  setMenuFor(null)
                  void removeGroupMessage(message)
                }}
              >
                <Icon name="trash" size={16} /> Удалить
              </button>
            )}
          </div>
        </>
      )}
    </PageShell>
  )
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useOutletContext, useParams } from 'react-router-dom'
import Avatar from '../../components/ui/Avatar'
import { ProfileAvatar, ProfileName } from '../../components/ui/UserProfile'
import MediaPicker, { type MediaTab } from '../../components/MediaPicker'
import { Icon } from '../../components/ui/Icon'
import { confirmDialog, notifyDialog, promptDialog } from '../../components/ui/Dialogs'
import Skeleton from '../../components/ui/Skeleton'
import Popover from '../../components/ui/Popover'
import MessageText from '../../components/chat/MessageText'
import { cx } from '../../lib/ui'
import { downloadFile } from '../../lib/download'
import { api, fileUrl } from '../../lib/net/api'
import { replaceMentionsWithIds } from '../../lib/mentions'
import { downscaleImage } from '../../lib/image'
import { pasteImageAttachments } from '../../lib/clipboardImages'
import { MAX_ATTACHMENT_BYTES, attachmentTooLargeMessage } from '../../lib/uploadLimits'
import { EMOJIS } from '../../lib/emoji'
import EmojiImg from '../../components/EmojiImg'
import { formatAgo, formatSize, renderContent, displayOf, plural } from '../../lib/format'
import { useIsMobile, useMobileActionsHost } from '../../hooks/useIsMobile'
import { useAppCtx } from '../../app/AppContext'

// Адрес из embed-карточки: только https или наша раздача /uploads/. Сервер
// валидирует то же самое, но клиент не должен зависеть от одного валидатора:
// рассинхрон версий не превратит href в javascript:/data:.
function embedHref(value?: string | null): string | null {
  if (!value) return null
  if (value.startsWith('/uploads/')) return fileUrl(value)
  return /^https:\/\//i.test(value) ? value : null
}
import { useAppData, type Community } from '../../app/AppData'
import { communityHubPath } from '../../lib/communityNavigation'
import './discussions.css'
import './thread.css'

interface PersonRef {
  id: string
  username: string
  displayName?: string | null
  avatarUrl?: string | null
}
interface ReactionAgg {
  emoji: string
  count: number
  mine: boolean
}
// Карточка от вебхука (сервер валидирует схему в lib/embed.ts).
interface EmbedCard {
  title?: string
  description?: string
  color?: string
  image?: string
  url?: string
  footer?: string
}
interface ThreadPost {
  id: string
  parentId: string | null
  content: string
  createdAt: string
  editedAt?: string | null
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
  attachmentSize?: number | null
  embed?: EmbedCard | null
  author: PersonRef
  reactions: ReactionAgg[]
  parent?: { id: string; content: string; author: PersonRef } | null
}

interface PendingFile {
  url: string
  name: string
  type: string
  size: number
}
interface ThreadDisc {
  id: string
  serverId: string
  title: string
  tags: string[]
  pinned: boolean
  createdAt: string
  updatedAt: string
  author: PersonRef
  posts: ThreadPost[]
  totalPosts?: number
  participantCount?: number
  participants?: PersonRef[]
  pageInfo?: { hasPrevious: boolean; hasNext: boolean; firstCursor: string | null; lastCursor: string | null }
}
type PageRequest = { limit: number; after?: string; before?: string; start?: string; latest?: boolean }
const firstPage: PageRequest = { limit: 100 }

export default function Thread() {
  const community = useOutletContext<Community>()
  const { discussionId = '' } = useParams()
  const nav = useNavigate()
  const isMobile = useIsMobile()
  const discussionsPath = isMobile ? `/communities/${community.id}/discussions` : communityHubPath(community.id, true)
  const { token, user } = useAppCtx()
  const meId = user.id
  const { nameOf, markDiscussionRead, setActiveDiscussion, socket } = useAppData()
  const loadVersion = useRef(0)
  const pageRequest = useRef<PageRequest>(firstPage)
  const resetScrollRequested = useRef<'start' | 'end' | null>(null)
  const scrollAfterLoad = useRef<'start' | 'end' | null>(null)
  const lastPageReached = useRef(false)
  const activeId = useRef(discussionId)
  useLayoutEffect(() => { activeId.current = discussionId }, [discussionId])
  const scrollRef = useRef<HTMLDivElement>(null)

  const [disc, setDisc] = useState<ThreadDisc | null>(null)
  useLayoutEffect(() => {
    const target = scrollAfterLoad.current
    if (target && scrollRef.current) scrollRef.current.scrollTop = target === 'end' ? scrollRef.current.scrollHeight : 0
    scrollAfterLoad.current = null
  }, [disc])
  const [loading, setLoading] = useState(true)
  const [paging, setPaging] = useState(false)
  const [pageError, setPageError] = useState('')
  const [newMessages, setNewMessages] = useState(false)
  const [text, setText] = useState('')
  const [multiline, setMultiline] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [replyTo, setReplyTo] = useState<ThreadPost | null>(null)
  // Открытая вкладка поповера композера (эмодзи/гифки/стикеры); null — закрыт.
  // Не путать с pickerFor — это пикер реакций на конкретный пост.
  const [pickerTab, setPickerTab] = useState<MediaTab | null>(null)
  const [pickerFor, setPickerFor] = useState<string | null>(null)
  // Пост, который сейчас правят, и черновик его текста. Правка живёт прямо в ленте,
  // а не в модалке: так видно соседние сообщения, ради которых текст и переписывают.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pendingFile, setPendingFile] = useState<PendingFile | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  // Ошибки отправки/правки/удаления раньше проглатывались: текст оставался, реакции не было.
  const [sendError, setSendError] = useState('')
  const [sending, setSending] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // Якорь всплывашки упоминаний — форма композера: она задаёт ширину и левый край,
  // как раньше при абсолютном позиционировании внутри формы.
  const [composerAnchor, setComposerAnchor] = useState<HTMLFormElement | null>(null)
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionIdx, setMentionIdx] = useState(0)
  const [rightOpen, setRightOpen] = useState(false)
  const mobileActionsHost = useMobileActionsHost(isMobile)

  const membersMap = useMemo(() => {
    const map = new Map<string, PersonRef>()
    for (const m of community.members) map.set(m.id, m)
    return map
  }, [community.members])

  const channelsMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string; serverId: string }>()
    for (const c of community.channels) {
      map.set(c.id, { id: c.id, name: c.name, serverId: community.id })
    }
    return map
  }, [community.channels, community.id])

  const load = useCallback(async (initial = false, page?: PageRequest, scroll: 'start' | 'end' = 'start') => {
    const version = ++loadVersion.current
    if (initial) setLoading(true)
    if (page) {
      pageRequest.current = page
      resetScrollRequested.current = scroll
      setPaging(true)
      setPageError('')
      setNewMessages(false)
    }
    try {
      const d = await api.getDiscussion(discussionId, token, pageRequest.current)
      if (version === loadVersion.current) {
        if (!page && lastPageReached.current && d.discussion.pageInfo?.hasNext) setNewMessages(true)
        lastPageReached.current = !d.discussion.pageInfo?.hasNext
        scrollAfterLoad.current = resetScrollRequested.current
        resetScrollRequested.current = null
        setDisc({ ...d.discussion })
        if (d.discussion.pageInfo) pageRequest.current = { limit: 100, ...(d.discussion.pageInfo.firstCursor ? { start: d.discussion.pageInfo.firstCursor } : {}) }
      }
    } catch {
      if (initial && version === loadVersion.current) setDisc(null)
      if (page && version === loadVersion.current) setPageError('Не удалось загрузить сообщения')
    } finally {
      if (version === loadVersion.current) { setLoading(false); setPaging(false) }
    }
  }, [discussionId, token])
  const cancelLoads = useCallback(() => { ++loadVersion.current }, [])
  useEffect(() => {
    void load(true, firstPage)
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true, refreshing = false, pending = false
    const refresh = () => {
      pending = true
      if (timer || refreshing || !live) return
      timer = setTimeout(() => {
        timer = undefined
        pending = false
        refreshing = true
        void load().finally(() => {
          refreshing = false
          if (live && pending) refresh()
        })
      }, 150)
    }
    const onActivity = (event: { discussionId?: string }) => {
      if (event.discussionId === discussionId) refresh()
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') refresh() }
    socket?.on('discussion_activity', onActivity)
    socket?.on('connect', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      live = false
      cancelLoads()
      clearTimeout(timer)
      socket?.off('discussion_activity', onActivity)
      socket?.off('connect', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [discussionId, load, socket, cancelLoads])

  // Пока тред открыт — гасим его непрочитанное и помечаем активным, чтобы новые
  // сообщения сюда не капали в индикатор колокольчика. На уходе — снимаем флаг.
  useEffect(() => {
    setActiveDiscussion(discussionId)
    markDiscussionRead(discussionId)
    return () => setActiveDiscussion(null)
  }, [discussionId, setActiveDiscussion, markDiscussionRead])

  // Авто-рост поля ответа под текст (до ~6 строк, дальше внутренний скролл) — как в личке.
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    const sh = ta.scrollHeight
    if (text) ta.style.height = Math.min(sh, 140) + 'px'
    setMultiline(!!text && sh > 34)
  }, [text])

  function toggleReact(postId: string, emoji: string) {
    setPickerFor(null)
    setDisc((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        posts: prev.posts.map((p) => {
          if (p.id !== postId) return p
          const existing = p.reactions.find((r) => r.emoji === emoji)
          let reactions: ReactionAgg[]
          if (existing) {
            if (existing.mine) {
              const count = existing.count - 1
              reactions =
                count > 0
                  ? p.reactions.map((r) => (r.emoji === emoji ? { ...r, count, mine: false } : r))
                  : p.reactions.filter((r) => r.emoji !== emoji)
            } else {
              reactions = p.reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r))
            }
          } else {
            reactions = [...p.reactions, { emoji, count: 1, mine: true }]
          }
          return { ...p, reactions }
        }),
      }
    })
    api.toggleReaction(postId, emoji, token).catch(() => load())
  }

  async function submit() {
    const content = text.trim()
    if ((!content && !pendingFile) || !disc || sending) return

    // Преобразуем @username в <@userId> перед отправкой на бэкенд
    const resolvedContent = replaceMentionsWithIds(content, community.members)

    setSendError('')
    setSending(true)
    try {
      const r = await api.addPost(disc.id, { content: resolvedContent, parentId: replyTo?.id, attachment: pendingFile ?? undefined }, token)
      if (activeId.current !== disc.id) return
      setDisc((prev) => (prev && prev.id === disc.id && !prev.posts.some(p => p.id === r.post.id) ? { ...prev, posts: [...prev.posts, r.post].slice(-100) } : prev))
      setText('')
      setReplyTo(null)
      setPickerTab(null)
      setPendingFile(null)
      setUploadError('')
      void load(false, { limit: 100, latest: true }, 'end')
    } catch {
      // Черновик не трогаем: человек повторит отправку тем же текстом.
      setSendError('Не удалось отправить сообщение')
    } finally {
      setSending(false)
    }
  }
  function send(e: FormEvent) {
    e.preventDefault()
    void submit()
  }
  // Гифка/стикер из пикера уезжает сразу отдельным постом: в тексте только URL,
  // получатели рендерят его инлайн-анимацией (см. renderContent в lib/format).
  async function sendGif(url: string) {
    if (!disc) return
    setPickerTab(null)
    try {
      const r = await api.addPost(disc.id, { content: url, parentId: replyTo?.id }, token)
      if (activeId.current !== disc.id) return
      setDisc((prev) => (prev && prev.id === disc.id && !prev.posts.some(p => p.id === r.post.id) ? { ...prev, posts: [...prev.posts, r.post].slice(-100) } : prev))
      setReplyTo(null)
      void load(false, { limit: 100, latest: true }, 'end')
    } catch {
      setSendError('Не удалось отправить GIF')
    }
  }
  const mentionCandidates = mentionQuery !== null
    ? community.members
        .filter((m) => {
          const q = mentionQuery
          return m.username.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q)
        })
        .slice(0, 8)
    : []
  function detectMention(value: string, cursorPos: number) {
    const before = value.slice(0, cursorPos)
    const match = before.match(/@([^\s<@]*)$/)
    if (match) { setMentionQuery(match[1].toLowerCase()); setMentionIdx(0) }
    else setMentionQuery(null)
  }
  function insertMention(member: PersonRef) {
    const el = textareaRef.current
    const cursorPos = el?.selectionStart ?? text.length
    const before = text.slice(0, cursorPos)
    const match = before.match(/@([^\s<@]*)$/)
    if (!match) return
    const start = cursorPos - match[0].length
    const token = `@${member.username} `
    const newText = text.slice(0, start) + token + text.slice(cursorPos)
    setText(newText)
    setMentionQuery(null)
    setTimeout(() => { const pos = start + token.length; el?.setSelectionRange(pos, pos); el?.focus() }, 0)
  }
  function handleMentionKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionQuery === null || mentionCandidates.length === 0) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIdx((i) => Math.min(i + 1, mentionCandidates.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIdx((i) => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertMention(mentionCandidates[mentionIdx]) }
    else if (e.key === 'Escape') { e.preventDefault(); setMentionQuery(null) }
  }

  async function uploadAttachment(file: File) {
    setUploadError('')
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setUploadError(attachmentTooLargeMessage)
      return
    }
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
    e.target.value = ''
    if (file) void uploadAttachment(file)
  }

  async function togglePin() {
    if (!disc) return
    setMenuOpen(false)
    try {
      const r = await api.pinDiscussion(disc.id, token)
      setDisc((prev) => (prev ? { ...prev, pinned: r.pinned } : prev))
    } catch {
      /* игнор */
    }
  }
  async function removeDiscussion() {
    if (!disc) return
    if (!(await confirmDialog({ title: 'Удалить текстовый канал?', message: 'Все сообщения будут удалены.', confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.deleteDiscussion(disc.id, token)
      void nav(discussionsPath)
    } catch {
      setSendError('Не удалось удалить текстовый канал')
    }
  }
  function startEdit(p: ThreadPost) {
    setEditingId(p.id)
    setEditText(p.content)
  }
  function cancelEdit() {
    setEditingId(null)
    setEditText('')
  }
  async function saveEdit(p: ThreadPost) {
    const content = editText.trim()
    // Пустой текст допустим только у поста, который держится на вложении, — как на сервере.
    if (!content && !p.attachmentUrl) return
    if (content === p.content) return cancelEdit()
    setEditBusy(true)
    try {
      const r = await api.editPost(p.id, content, token)
      setDisc((prev) =>
        prev
          ? { ...prev, posts: prev.posts.map((x) => (x.id === p.id ? { ...x, ...r.post } : x)) }
          : prev
      )
      cancelEdit()
    } catch {
      // Сообщение осталось прежним, черновик не трогаем.
      setSendError('Не удалось сохранить изменения')
    } finally {
      setEditBusy(false)
    }
  }
  async function removePost(p: ThreadPost) {
    if (!(await confirmDialog({ title: 'Удалить это сообщение?', confirmLabel: 'Удалить', danger: true }))) return
    try {
      await api.deletePost(p.id, token)
      // Удаление верхнего поста каскадом уносит и ответы на него — перечитываем тред.
      await load()
    } catch {
      setSendError('Не удалось удалить сообщение')
    }
  }
  async function reportPost(p: ThreadPost) {
    const reason = await promptDialog({
      title: 'Пожаловаться на сообщение?',
      message: 'Опишите причину (необязательно).',
      label: 'Причина',
      confirmLabel: 'Отправить'
    })
    if (reason === null) return
    try {
      await api.report('post', p.id, reason, token)
      notifyDialog('Жалоба отправлена — модераторы её рассмотрят.')
    } catch {
      notifyDialog('Не удалось отправить жалобу')
    }
  }

  const backBtn = (
    <button className="ds-back" onClick={() => nav(discussionsPath)}>
      <Icon name="chevron-right" size={15} className="cmu-back-ic" /> К текстовым каналам
    </button>
  )

  if (loading) {
    return (
      <div className="cmu-2col no-right">
        <div className="cmu-center">
          {backBtn}
          <div className="ds-empty" role="status" aria-label="Загрузка" style={{ display: 'grid', gap: 10 }}>
            <Skeleton width="50%" height={18} />
            <Skeleton width="70%" height={18} />
            <Skeleton width="40%" height={18} />
          </div>
        </div>
      </div>
    )
  }
  if (!disc) {
    return (
      <div className="cmu-2col no-right">
        <div className="cmu-center">
          {backBtn}
          <div className="ds-empty">Канал не найден</div>
        </div>
      </div>
    )
  }

  const posts = disc.posts
  const totalPosts = disc.totalPosts ?? posts.length

  const seen = new Set<string>()
  const participants: PersonRef[] = []
  posts.forEach((p) => {
    if (!seen.has(p.author.id)) {
      seen.add(p.author.id)
      participants.push(p.author)
    }
  })
  const participantCount = disc.participantCount ?? participants.length
  const participantAvatars = disc.participants ?? participants

  const myRole = community.members.find((m) => m.id === meId)?.role
  // Закреплять/удалять тему могут владелец, админ или модератор сообщества
  // (и глобальный админ сервиса); удалить свою тему может и её автор.
  const canModerate = community.ownerId === meId || !!user.isAdmin || myRole === 'admin' || myRole === 'moderator'
  const canPin = canModerate
  const canDelete = disc.author.id === meId || canModerate
  const canManage = canPin || canDelete

  function renderPost(p: ThreadPost, isReply: boolean): ReactNode {
    const embedLink = embedHref(p.embed?.url)
    const embedImageLink = embedHref(p.embed?.url || p.embed?.image)
    return (
      <div className={cx('th-post', isReply && 'reply')} key={p.id} data-post-id={p.id}>
        <ProfileAvatar user={p.author} size={isReply ? 30 : 38} />
        <div className="th-post-body">
          {p.parent && <div className="th-parent-preview">
            <span>Ответ</span> <b>{nameOf(p.parent.author)}</b>: {p.parent.content}
          </div>}
          <div className="th-post-head">
            <ProfileName user={p.author} className="th-post-author" />
            <span className="th-post-time">{formatAgo(p.createdAt)}</span>
            {p.editedAt && <span className="th-post-edited">изменено</span>}
          </div>
          {editingId === p.id ? (
            <div className="th-edit">
              <textarea
                className="th-edit-input"
                value={editText}
                autoFocus
                rows={3}
                onChange={(e) => setEditText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') cancelEdit()
                  // Enter отправляет, как в композере; перенос строки — Shift+Enter.
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void saveEdit(p)
                  }
                }}
              />
              <div className="th-edit-actions">
                <button className="th-edit-save" onClick={() => saveEdit(p)} disabled={editBusy}>
                  Сохранить
                </button>
                <button className="th-edit-cancel" onClick={cancelEdit} disabled={editBusy}>
                  Отмена
                </button>
                <span className="th-edit-hint">Enter — сохранить, Esc — отменить</span>
              </div>
            </div>
          ) : (
            p.content && (
              <div className="th-post-content">
                <MessageText
                  text={p.content}
                  own={p.author.id === meId}
                  render={(value) => renderContent(
                    value,
                    membersMap,
                    channelsMap,
                    (userId) => void nav(`/messages/${userId}`),
                    (channelId) => {
                      const chan = community.channels.find(c => c.id === channelId)
                      if (chan?.type === 'voice') {
                        void nav(`/communities/${community.id}/voice`)
                      } else {
                        void nav(discussionsPath)
                      }
                    },
                    token
                  )}
                />
              </div>
            )
          )}
          {p.attachmentUrl &&
            ((p.attachmentType || '').startsWith('image') ? (
              <img
                className="th-post-img"
                src={fileUrl(p.attachmentUrl)}
                alt=""
                onClick={() => window.open(fileUrl(p.attachmentUrl!), '_blank', 'noopener,noreferrer')}
              />
            ) : (
              <a
                className="th-post-file"
                href={fileUrl(p.attachmentUrl)}
                download={p.attachmentName || 'файл'}
                target="_blank"
                rel="noreferrer"
                title={`Скачать ${p.attachmentName || 'файл'}`}
                onClick={(event) => {
                  event.preventDefault()
                  void downloadFile(fileUrl(p.attachmentUrl!), p.attachmentName || 'файл')
                }}
              >
                <Icon name="download" size={16} /> {p.attachmentName || 'файл'}
              </a>
            ))}
          {p.embed && (
            <div
              className="th-embed"
              style={p.embed.color ? { borderLeftColor: p.embed.color } : undefined}
            >
              {p.embed.title && (
                <div className="th-embed-title">
                  {embedLink ? (
                    <a href={embedLink} target="_blank" rel="noreferrer">
                      {p.embed.title}
                    </a>
                  ) : (
                    p.embed.title
                  )}
                </div>
              )}
              {p.embed.description && <div className="th-embed-desc">{p.embed.description}</div>}
              {p.embed.image && (
                <a
                  className="th-embed-image-link"
                  href={embedImageLink || '#'}
                  target="_blank"
                  rel="noreferrer"
                  onClick={embedImageLink ? undefined : (event) => event.preventDefault()}
                >
                  <img
                    className="th-embed-image"
                    src={p.embed.image.startsWith('/') ? fileUrl(p.embed.image) : p.embed.image}
                    alt=""
                    loading="lazy"
                  />
                </a>
              )}
              {p.embed.footer && <div className="th-embed-footer">{p.embed.footer}</div>}
            </div>
          )}
          <div className="th-post-actions">
            {p.reactions.map((r) => (
              <button
                className={cx('th-react', r.mine && 'mine')}
                key={r.emoji}
                onClick={() => toggleReact(p.id, r.emoji)}
              >
                <EmojiImg em={r.emoji} /> <span>{r.count}</span>
              </button>
            ))}
            <button
              className="th-react-add"
              title="Реакция"
              onClick={() => setPickerFor(pickerFor === p.id ? null : p.id)}
            >
              <Icon name="smile" size={16} />
            </button>
            {!isReply && (
              <button className="th-reply-btn" onClick={() => setReplyTo(p)}>
                <Icon name="chat" size={15} /> Ответить
              </button>
            )}
            {p.author.id !== meId && (
              <button className="th-reply-btn" onClick={() => reportPost(p)} title="Пожаловаться">
                <Icon name="shield" size={15} /> Пожаловаться
              </button>
            )}
            {p.author.id === meId && editingId !== p.id && (
              <button className="th-reply-btn" onClick={() => startEdit(p)} title="Изменить сообщение">
                <Icon name="edit" size={15} /> Изменить
              </button>
            )}
            {(p.author.id === meId || canModerate) && (
              <button className="th-reply-btn th-del-btn" onClick={() => removePost(p)} title="Удалить сообщение">
                <Icon name="close" size={15} /> Удалить
              </button>
            )}
          </div>
          {pickerFor === p.id && (
            <div className="th-emoji">
              {EMOJIS.map((em) => (
                <button key={em} className="th-emoji-btn" onClick={() => toggleReact(p.id, em)}>
                  <EmojiImg em={em} />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    )
  }

  const panelButton = (
    <button
      type="button"
      className="cmu-right-toggle"
      onClick={() => setRightOpen(true)}
      aria-label="Показать панель"
    >
      <Icon name="menu" size={18} />
      <span>Панель</span>
    </button>
  )

  return (
    <div className="cmu-2col">
      {isMobile && mobileActionsHost && panelButton ? createPortal(panelButton, mobileActionsHost) : null}

      <main className="th-main">
        <div className="th-scroll" ref={scrollRef} aria-busy={paging}>
          {backBtn}

          <div className="th-header">
            <span className="th-header-ic">
              <Icon name="chat" size={22} />
            </span>
            <div className="th-header-main">
              <h1>
                {disc.pinned && <Icon name="pin" size={16} className="th-pin-ic" />}
                {disc.title}
              </h1>
              {disc.tags.length > 0 && (
                <div className="th-header-tags">
                  {disc.tags.map((t) => (
                    <span className="ds-tag" key={t}>
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <div className="th-header-stats">
                {totalPosts} {plural(totalPosts, 'сообщение', 'сообщения', 'сообщений')} · автор{' '}
                {nameOf(disc.author)} · {formatAgo(disc.createdAt)}
              </div>
            </div>
            <div className="th-header-actions" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
              {(!isMobile || !mobileActionsHost) && panelButton}
              {canManage && (
                <div className="th-more-wrap">
                  <button className="th-more" onClick={() => setMenuOpen((o) => !o)}>
                    <Icon name="dots" size={18} />
                  </button>
                  {menuOpen && (
                    <>
                      <div className="fr-menu-backdrop" onClick={() => setMenuOpen(false)} />
                      <div className="fr-menu">
                        {canPin && (
                          <button onClick={togglePin}>
                            <Icon name="pin" size={16} /> {disc.pinned ? 'Открепить' : 'Закрепить'}
                          </button>
                        )}
                        {canDelete && (
                          <button className="fr-menu-danger" onClick={removeDiscussion}>
                            <Icon name="close" size={16} /> Удалить канал
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {disc.pageInfo && (disc.pageInfo.hasPrevious || disc.pageInfo.hasNext) && <nav className="th-pagination" aria-label="Страницы канала">
            <button disabled={paging || !disc.pageInfo.hasPrevious} onClick={() => { void load(false, firstPage) }}>В начало</button>
            <button aria-label="Предыдущие сообщения" disabled={paging || !disc.pageInfo.hasPrevious} onClick={() => { void load(false, { limit: 100, before: disc.pageInfo!.firstCursor! }) }}>Назад</button>
            <button aria-label="Следующие сообщения" disabled={paging || !disc.pageInfo.hasNext} onClick={() => { void load(false, { limit: 100, after: disc.pageInfo!.lastCursor! }) }}>Далее</button>
            <button aria-label="К последним сообщениям" disabled={paging || !disc.pageInfo.hasNext} onClick={() => { void load(false, { limit: 100, latest: true }) }}>
              {newMessages ? <span role="status" aria-label="Новые сообщения">Новые</span> : 'В конец'}
            </button>
          </nav>}
          {pageError && <div role="alert" className="th-page-error">{pageError} <button disabled={paging} onClick={() => { void load(false, pageRequest.current) }}>Повторить</button></div>}
          <div className="th-posts" role="log" aria-live="polite" aria-relevant="additions">
            {posts.length === 0 && <div className="ds-empty">Пока нет сообщений — напишите первое.</div>}
            {posts.map((p) => renderPost(p, !!p.parentId))}
          </div>
        </div>

        <form className="th-composer" ref={setComposerAnchor} onSubmit={send}>
          <input type="file" ref={fileInputRef} hidden onChange={handleFilePick} />
          {mentionQuery !== null && mentionCandidates.length > 0 && (
            <Popover
              open
              anchor={composerAnchor}
              placement="above"
              onClose={() => setMentionQuery(null)}
              className="bare"
            >
              <div className="mention-popup" role="listbox" aria-label="Упоминания">
                {mentionCandidates.map((m, idx) => (
                  <button type="button" key={m.id} className={cx('mention-item', idx === mentionIdx && 'active')} onMouseEnter={() => setMentionIdx(idx)} onClick={() => insertMention(m)}>
                    <Avatar name={displayOf(m)} url={m.avatarUrl} size={26} />
                    <span className="mention-item-name">{displayOf(m)}</span>
                    <span className="mention-item-username">{m.username}</span>
                  </button>
                ))}
              </div>
            </Popover>
          )}
          {pickerTab && (
            <MediaPicker
              tab={pickerTab}
              onTabChange={setPickerTab}
              onPickEmoji={(em) => setText((t) => t + em)}
              onPickGif={(gif) => void sendGif(gif.url)}
              onClose={() => setPickerTab(null)}
            />
          )}
          {sendError && (
            <div className="th-attach">
              <span className="th-attach-err">{sendError}</span>
              <button type="button" className="th-attach-x" title="Скрыть" onClick={() => setSendError('')}>
                <Icon name="close" size={14} />
              </button>
            </div>
          )}
          {(pendingFile || uploading || uploadError) && (
            <div className="th-attach">
              {uploading ? (
                <span className="th-attach-load">Загрузка…</span>
              ) : pendingFile ? (
                <>
                  {pendingFile.type.startsWith('image/') ? (
                    <img className="th-attach-thumb" src={fileUrl(pendingFile.url)} alt="" />
                  ) : (
                    <Icon name="link" size={16} />
                  )}
                  <span className="th-attach-name">{pendingFile.name}</span>
                  <span className="th-attach-size">{formatSize(pendingFile.size)}</span>
                  <button
                    type="button"
                    className="th-attach-x"
                    title="Убрать"
                    onClick={() => {
                      setPendingFile(null)
                      setUploadError('')
                    }}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </>
              ) : (
                <span className="th-attach-err">{uploadError}</span>
              )}
            </div>
          )}
          {replyTo && (
            <div className="th-replying">
              <span>
                Ответ <b>{nameOf(replyTo.author)}</b>
              </span>
              <button type="button" onClick={() => setReplyTo(null)} title="Отменить">
                <Icon name="close" size={14} />
              </button>
            </div>
          )}
          <div className="th-comp-row">
            <button
              type="button"
              className="th-comp-ic"
              title="Прикрепить файл"
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="paperclip" size={20} />
            </button>
            <div className={'th-comp-field' + (multiline ? ' multiline' : '')}>
              <textarea
                ref={textareaRef}
                value={text}
                rows={1}
                onChange={(e) => { setText(e.target.value); detectMention(e.target.value, e.target.selectionStart ?? e.target.value.length) }}
                onKeyDown={(e) => {
                  if (mentionQuery !== null && mentionCandidates.length > 0) { handleMentionKey(e); if (['ArrowDown','ArrowUp','Tab','Escape'].includes(e.key) || (e.key === 'Enter' && mentionCandidates.length > 0)) return }
                  if (!isMobile && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void submit()
                  }
                }}
                onPaste={(event) => pasteImageAttachments(event, (files) => void uploadAttachment(files[0]), uploading)}
                placeholder={replyTo ? `Ответить ${nameOf(replyTo.author)}` : 'Написать сообщение'}
              />
              <button
                type="button"
                className="th-comp-emoji"
                title="Эмодзи, GIF и стикеры"
                data-picker-toggle
                onClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
              >
                <Icon name="smile" size={20} />
              </button>
            </div>
            <button type="submit" className="th-send" disabled={sending || (!text.trim() && !pendingFile)} title="Отправить">
              <Icon name="send" size={20} />
            </button>
          </div>
        </form>
      </main>

      <aside className="cmu-right">
        <div className="th-rp-title">О теме</div>
        {disc.pinned && (
          <div className="th-rp-card th-pinned-card">
            <Icon name="pin" size={16} /> Закреплённая тема
          </div>
        )}
        <div className="th-rp-card">
          <div className="th-rp-row">
            <span>Автор</span>
            <b>{nameOf(disc.author)}</b>
          </div>
          <div className="th-rp-row">
            <span>Создано</span>
            <b>{formatAgo(disc.createdAt)}</b>
          </div>
          <div className="th-rp-row">
            <span>Сообщений</span>
            <b>{totalPosts}</b>
          </div>
          <div className="th-rp-row">
            <span>Участников</span>
            <b>{participantCount}</b>
          </div>
        </div>
        <div className="th-rp-title th-rp-sub">Активные участники</div>
        <div className="th-rp-card">
          <div className="th-participants">
            {participantAvatars.slice(0, 12).map((m) => <ProfileAvatar key={m.id} user={m} size={32} />)}
            {participantCount === 0 && <div className="ds-rp-empty">Пока никого</div>}
          </div>
        </div>
      </aside>
      {rightOpen && (
        <>
          <div className="cmu-right-backdrop" onClick={() => setRightOpen(false)} />
          <aside className="cmu-right cmu-right-drawer">
            <button
              type="button"
              className="cmu-right-close"
              onClick={() => setRightOpen(false)}
              aria-label="Закрыть"
            >
              <Icon name="close" size={18} />
            </button>
            <div className="th-rp-title">О теме</div>
            {disc.pinned && (
              <div className="th-rp-card th-pinned-card">
                <Icon name="pin" size={16} /> Закреплённая тема
              </div>
            )}
            <div className="th-rp-card">
              <div className="th-rp-row">
                <span>Автор</span>
                <b>{nameOf(disc.author)}</b>
              </div>
              <div className="th-rp-row">
                <span>Создано</span>
                <b>{formatAgo(disc.createdAt)}</b>
              </div>
              <div className="th-rp-row">
                <span>Сообщений</span>
                <b>{totalPosts}</b>
              </div>
              <div className="th-rp-row">
                <span>Участников</span>
                <b>{participantCount}</b>
              </div>
            </div>
            <div className="th-rp-title th-rp-sub">Активные участники</div>
            <div className="th-rp-card">
              <div className="th-participants">
                {participantAvatars.slice(0, 12).map((m) => <ProfileAvatar key={m.id} user={m} size={32} />)}
                {participantCount === 0 && <div className="ds-rp-empty">Пока никого</div>}
              </div>
            </div>
          </aside>
        </>
      )}
    </div>
  )
}

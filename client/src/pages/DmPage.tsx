import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
} from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import Modal from '../components/ui/Modal'
import VoiceMessage from '../components/VoiceMessage'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { api, fileUrl } from '../lib/api'
import { decryptList, decryptDmContent, canEncryptWith } from '../lib/e2ee'
import { downscaleImage } from '../lib/image'
import { EMOJIS } from '../lib/emoji'
import { formatDayLabel, formatLastSeen, formatSize, formatTime } from '../lib/format'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Attachment, type DMMessage, type PersonUser } from '../app/AppData'
import { useVoiceCtx } from '../app/VoiceProvider'
import { useIsMobile } from '../lib/useIsMobile'
import MessagesSidebar from './MessagesSidebar'
import './messages.css'

// Подсветка совпадений поиска внутри текста сообщения
function highlight(text: string, q: string): ReactNode {
  const lower = text.toLowerCase()
  const out: ReactNode[] = []
  let i = 0
  let k = 0
  let idx = lower.indexOf(q, i)
  while (idx !== -1) {
    if (idx > i) out.push(text.slice(i, idx))
    out.push(
      <mark className="ms-hl" key={k++}>
        {text.slice(idx, idx + q.length)}
      </mark>
    )
    i = idx + q.length
    idx = lower.indexOf(q, i)
  }
  if (i < text.length) out.push(text.slice(i))
  return out
}

export default function DmPage() {
  const { userId = '' } = useParams()
  const { token, user } = useAppCtx()
  const meId = user.id
  const data = useAppData()
  const { socket, friends, conversations, online, nameOf, nicknames, sendDm, markDmRead, setActiveDm, notifyDmTyping, setFriendNickname, favorites, toggleFavorite, removeFriend, statusOf } =
    data
  const voice = useVoiceCtx()
  const nav = useNavigate()
  const isMobile = useIsMobile()

  const [messages, setMessages] = useState<DMMessage[]>([])
  const [text, setText] = useState('')
  const [peerTyping, setPeerTyping] = useState(false)
  const [pendingFile, setPendingFile] = useState<Attachment | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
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

  // Активно ли сквозное шифрование с этим собеседником (есть ключи у обеих сторон) — для индикатора.
  const [e2eOn, setE2eOn] = useState(false)
  useEffect(() => {
    let cancelled = false
    canEncryptWith(userId).then((ok) => !cancelled && setE2eOn(ok))
    return () => {
      cancelled = true
    }
  }, [userId, messages.length])

  // Загрузка истории + пометка «прочитано» + активный диалог
  useEffect(() => {
    if (!userId) return
    setActiveDm(userId)
    markDmRead(userId)
    let cancelled = false
    api
      .getDmMessages(userId, token)
      .then(async (d) => {
        const msgs = await decryptList<DMMessage>(userId, d.messages) // снимаем E2E-шифрование истории
        if (!cancelled) setMessages(msgs)
      })
      .catch(() => {
        if (!cancelled) setMessages([])
      })
    return () => {
      cancelled = true
      setActiveDm(null)
    }
  }, [userId, token, setActiveDm, markDmRead])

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
      const content = await decryptDmContent(userId, m.content) // E2E → открытый текст (или как есть)
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, { ...m, content }]))
      if (m.senderId !== meId) markDmRead(userId)
    }
    function onTyping(p: { fromUserId: string }) {
      if (p.fromUserId !== userId) return
      setPeerTyping(true)
      clearTimeout(typingTimer.current)
      typingTimer.current = setTimeout(() => setPeerTyping(false), 4000)
    }
    socket.on('dm_message', onMsg)
    socket.on('dm_typing', onTyping)
    return () => {
      socket.off('dm_message', onMsg)
      socket.off('dm_typing', onTyping)
    }
  }, [socket, userId, meId, markDmRead])

  // Сброс состояния прокрутки при переходе в другой диалог
  useEffect(() => {
    justOpenedRef.current = true
    prevLenRef.current = 0
    setShowScrollBtn(false)
    setNewCount(0)
  }, [userId])

  // Умная автопрокрутка: при первом показе диалога и для своих сообщений — всегда вниз;
  // при чужом сообщении прокручиваем, только если пользователь уже у низа (иначе не
  // вырываем его из чтения истории — вместо этого копим счётчик на кнопке «вниз»).
  useEffect(() => {
    const el = msgsRef.current
    const grew = messages.length > prevLenRef.current
    const lastOwn = messages.length > 0 && messages[messages.length - 1].senderId === meId
    prevLenRef.current = messages.length
    if (!el) return
    if (justOpenedRef.current && messages.length > 0) {
      bottomRef.current?.scrollIntoView() // мгновенно при открытии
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
  }, [messages, peerTyping, meId])

  // Слежение за прокруткой ленты — показать/скрыть кнопку «вниз»
  function onMsgsScroll() {
    const el = msgsRef.current
    if (!el) return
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

  function submit() {
    if (!text.trim() && !pendingFile) return
    sendDm(peer, text, pendingFile ?? undefined) // прилетит эхом и отрисуется
    setText('')
    setPendingFile(null)
    setUploadError('')
    setEmojiOpen(false)
  }
  function send(e: FormEvent) {
    e.preventDefault()
    submit()
  }
  async function removeFriendAndLeave() {
    setMoreOpen(false)
    if (!window.confirm(`Удалить ${nameOf(peer)} из друзей?`)) return
    await removeFriend(userId)
    nav('/messages')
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
      nav('/messages')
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
  // Прокрутка к закреплённому сообщению в ленте + кратковременная подсветка.
  // Если сообщение старше загруженных 50 — его нет в DOM, тогда ничего не делаем.
  function scrollToMessage(id: string) {
    const el = document.querySelector(`[data-mid="${id}"]`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.add('ms-row-flash')
    setTimeout(() => el.classList.remove('ms-row-flash'), 1600)
  }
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
    e.target.value = ''
    if (file) uploadAttachment(file)
  }
  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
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
      const res = await api.uploadFile(file, token)
      sendDm(peer, '', res) // отправляем сразу как голосовое (audio-вложение)
    } catch {
      setUploadError('Не удалось отправить голосовое')
    } finally {
      setVoiceSending(false)
    }
  }
  function fmtRec(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }
  const canSendMessage = !!text.trim() || !!pendingFile
  // Остановить запись/освободить микрофон при уходе со страницы
  useEffect(() => {
    return () => {
      recStreamRef.current?.getTracks().forEach((t) => t.stop())
      clearInterval(recTimerRef.current)
    }
  }, [])

  // Файлы и ссылки для инфо-панели
  const files = messages.filter((m) => m.attachmentUrl).slice(-10).reverse()
  const links = messages
    .flatMap((m) => (m.content.match(/https?:\/\/\S+/g) || []).map((url) => ({ url, id: m.id })))
    .reverse()
    .slice(0, 10)

  // Поиск по переписке: фильтр загруженных сообщений по тексту
  const sq = searchQuery.trim().toLowerCase()
  const shownMessages = sq
    ? messages.filter((m) => m.content && m.content.toLowerCase().includes(sq))
    : messages

  // Сборка ленты: разделители по дням + пузырьки
  const items: ReactNode[] = []
  let lastDay = ''
  for (const m of shownMessages) {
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
    const isImage = m.attachmentUrl && (m.attachmentType || '').startsWith('image')
    const isAudio = m.attachmentUrl && (m.attachmentType || '').startsWith('audio')
    items.push(
      <div className={cx('ms-row', own && 'own', m.pinned && 'pinned')} key={m.id} data-mid={m.id}>
        <div className="ms-bubble">
          {m.content && <span>{sq ? highlight(m.content, sq) : m.content}</span>}
          {m.attachmentUrl &&
            (isImage ? (
              <img src={fileUrl(m.attachmentUrl)} alt="" onClick={() => window.open(fileUrl(m.attachmentUrl!), '_blank')} />
            ) : isAudio ? (
              <VoiceMessage src={fileUrl(m.attachmentUrl)} />
            ) : (
              <a className="ms-file" href={fileUrl(m.attachmentUrl)} target="_blank" rel="noreferrer">
                <Icon name="link" size={16} /> {m.attachmentName || 'файл'}
              </a>
            ))}
          <span className="ms-time">{formatTime(m.createdAt)}</span>
        </div>
        <button
          className={cx('ms-pin-btn', m.pinned && 'on')}
          title={m.pinned ? 'Открепить' : 'Закрепить'}
          onClick={() => togglePin(m)}
        >
          <Icon name="pin" size={13} />
        </button>
      </div>
    )
  }

  const right = (
    <div>
      <div className="ms-info-head">
        <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={64} online={isOnline} />
        <div className="ms-info-name">{nameOf(peer)}</div>
        <div className={cx('ms-info-status', isOnline && 'online')}>
          {isOnline ? 'в сети' : formatLastSeen(peer.lastSeenAt)}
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
                    {m.content || (m.attachmentUrl ? `📎 ${m.attachmentName || 'вложение'}` : '')}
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

      <div className="ms-info-sec">Медиа, ссылки и файлы</div>
      {files.length === 0 && links.length === 0 ? (
        <div className="ms-info-empty">Файлов и ссылок пока нет</div>
      ) : (
        <div className="ms-info-list">
          {files.map((m) => (
            <div className="ms-info-file" key={m.id}>
              <Icon name="link" size={16} />
              <a href={fileUrl(m.attachmentUrl!)} target="_blank" rel="noreferrer">
                {m.attachmentName || 'файл'}
              </a>
            </div>
          ))}
          {links.map((l, i) => (
            <div className="ms-info-file" key={'l' + i}>
              <Icon name="link" size={16} />
              <a href={l.url} target="_blank" rel="noreferrer">
                {l.url}
              </a>
            </div>
          ))}
        </div>
      )}
    </div>
  )
  const sidebar = isMobile ? undefined : <MessagesSidebar />

  return (
    <>
      <PageShell sidebar={sidebar} right={isMobile ? undefined : right} centerClassName="ms-center">
        <div className="ms-dlg">
        <div className="ms-dlg-head">
          {isMobile && (
            <button className="ms-back" onClick={() => nav('/messages')} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
          )}
          <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={40} online={isOnline} />
          <div
            className="ms-dlg-meta"
            onClick={isMobile ? () => setInfoOpen(true) : undefined}
            style={isMobile ? { cursor: 'pointer' } : undefined}
          >
            <div className="ms-dlg-name">{nameOf(peer)}</div>
            <div className={cx('ms-dlg-status', isOnline && 'online')}>
              {isOnline ? 'в сети' : formatLastSeen(peer.lastSeenAt)}
            </div>
          </div>
          <div className="ms-dlg-actions">
            {e2eOn && (
              <span className="ms-e2e" title="Сквозное шифрование включено — сервер не видит переписку">
                <Icon name="lock" size={14} />
              </span>
            )}
            <button
              className={cx('ms-icon-btn', searchOpen && 'active')}
              title="Поиск по сообщениям"
              onClick={() => {
                setSearchOpen((o) => !o)
                setSearchQuery('')
              }}
            >
              <Icon name="search" size={18} />
            </button>
            {isFriend && (
              <button className="ms-icon-btn" title="Позвонить" onClick={() => voice.startCall(peer)}>
                <Icon name="phone" size={18} />
              </button>
            )}
            <div className="ms-more-wrap">
              <button
                className={cx('ms-icon-btn', moreOpen && 'active')}
                title="Ещё"
                onClick={() => setMoreOpen((o) => !o)}
              >
                <Icon name="dots" size={18} />
              </button>
              {moreOpen && (
                <>
                  <div className="fr-menu-backdrop" onClick={() => setMoreOpen(false)} />
                  <div className="fr-menu">
                    <button
                      onClick={() => {
                        setProfileOpen(true)
                        setMoreOpen(false)
                      }}
                    >
                      <Icon name="friends" size={16} /> Профиль
                    </button>
                    {isFriend && (
                      <button
                        onClick={() => {
                          toggleFavorite(userId)
                          setMoreOpen(false)
                        }}
                      >
                        <Icon name="star" size={16} /> {favorites.has(userId) ? 'Убрать из избранного' : 'В избранное'}
                      </button>
                    )}
                    <button onClick={reportUser}>
                      <Icon name="shield" size={16} /> Пожаловаться
                    </button>
                    {isFriend && (
                      <button className="fr-menu-danger" onClick={removeFriendAndLeave}>
                        <Icon name="close" size={16} /> Удалить из друзей
                      </button>
                    )}
                    <button className="fr-menu-danger" onClick={blockAndLeave}>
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
            {sq && <span className="ms-search-count">{shownMessages.length}</span>}
            <button
              type="button"
              className="ms-search-x"
              title="Закрыть поиск"
              onClick={() => {
                setSearchOpen(false)
                setSearchQuery('')
              }}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}

        <div className="ms-scrollwrap">
          <div className="ms-msgs" ref={msgsRef} onScroll={onMsgsScroll}>
            {messages.length === 0 && <div className="ms-empty">Начните переписку с {nameOf(peer)} 👋</div>}
            {messages.length > 0 && sq && shownMessages.length === 0 && (
              <div className="ms-empty">Ничего не найдено</div>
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

        <form className="ms-composer" onSubmit={send}>
          <input type="file" ref={fileInputRef} hidden onChange={handleFilePick} />
          {emojiOpen && (
            <div className="ms-emoji">
              {EMOJIS.map((em) => (
                <button type="button" key={em} className="ms-emoji-btn" onClick={() => setText((t) => t + em)}>
                  {em}
                </button>
              ))}
            </div>
          )}
          {(pendingFile || uploading || uploadError) && (
            <div className="ms-attach">
              {uploading ? (
                <span className="ms-attach-load">Загрузка…</span>
              ) : pendingFile ? (
                <>
                  {pendingFile.type.startsWith('image/') ? (
                    <img className="ms-attach-thumb" src={fileUrl(pendingFile.url)} alt="" />
                  ) : (
                    <Icon name="link" size={16} />
                  )}
                  <span className="ms-attach-name">{pendingFile.name}</span>
                  <span className="ms-attach-size">{formatSize(pendingFile.size)}</span>
                  <button
                    type="button"
                    className="ms-attach-x"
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
                <span className="ms-attach-err">{uploadError}</span>
              )}
            </div>
          )}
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
                onClick={() => fileInputRef.current?.click()}
              >
                <Icon name="paperclip" size={20} />
              </button>
              <div className={'ms-comp-field' + (multiline ? ' multiline' : '')}>
                <textarea
                  ref={textareaRef}
                  value={text}
                  rows={1}
                  onChange={(e) => {
                    setText(e.target.value)
                    if (e.target.value) notifyDmTyping(userId)
                  }}
                  onKeyDown={(e) => {
                    // Десктоп: Enter — отправить, Shift+Enter — перенос строки.
                    // Мобилка: Enter всегда переносит строку (отправка кнопкой), чтобы можно
                    // было писать в несколько строк. isComposing — не рвать ввод через IME.
                    if (!isMobile && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      submit()
                    }
                  }}
                  onPaste={handlePaste}
                  placeholder={isMobile ? 'Сообщение…' : `Сообщение для ${nameOf(peer)}`}
                />
                <button type="button" className="ms-comp-emoji" title="Эмодзи" onClick={() => setEmojiOpen((o) => !o)}>
                  <Icon name="smile" size={20} />
                </button>
              </div>
              <button
                type={canSendMessage ? 'submit' : 'button'}
                className="ms-send"
                disabled={uploading || voiceSending}
                title={canSendMessage ? 'Отправить' : 'Записать голосовое'}
                onClick={canSendMessage ? undefined : startRecording}
              >
                <Icon name={canSendMessage ? 'send' : 'mic'} size={20} />
              </button>
            </div>
          )}
        </form>
      </div>
      </PageShell>

      {profileOpen && (
        <Modal title="Профиль" onClose={() => setProfileOpen(false)}>
          <div className="fr-profile">
            <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={72} online={isOnline} />
            <div className="fr-profile-name">{nameOf(peer)}</div>
            <div className={cx('fr-profile-status', isOnline && 'online')}>
              {isOnline ? statusOf(userId) || 'в сети' : formatLastSeen(peer.lastSeenAt)}
            </div>
          </div>
        </Modal>
      )}

      {isMobile && infoOpen && (
        <div className="ms-info-sheet">
          <header className="ms-info-sheet-head">
            <button className="ms-back" onClick={() => setInfoOpen(false)} aria-label="Назад">
              <Icon name="chevron-left" size={22} />
            </button>
            <span>Сведения</span>
          </header>
          <div className="ms-info-sheet-body">{right}</div>
        </div>
      )}
    </>
  )
}

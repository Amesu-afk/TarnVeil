import { useEffect, useRef, useState, Fragment, type FormEvent, type ChangeEvent, type ClipboardEvent } from 'react'
import { api, fileUrl } from '../lib/api'
import { downscaleImage } from '../lib/image'
import { connectSocket, getSocket, disconnectSocket } from '../lib/socket'
import { useVoice } from '../lib/useVoice'

interface User {
  id: string
  username: string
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
  author: { id: string; username: string }
}
interface VoiceMember {
  socketId: string
  userId: string
  username: string
}
type VoiceState = Record<string, VoiceMember[]>

interface AdminUser {
  id: string
  username: string
  createdAt: string
  _count: { messages: number; ownedServers: number; memberships: number }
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

// Набор смайлов для быстрой вставки
const EMOJIS = ['😀','😂','😅','😊','😍','😎','🤔','😢','😡','👍','👎','🙏','🔥','🎉','❤️','💯','✅','❌','👀','🚀','🥳','😴','🤝','💪','🙌','🤩','😜','😱','🤯','🫡','👋','🍕','☕','🎮','😭','🥺','😉','🤣','💀','✨']

interface Props {
  token: string
  user: User
  onLogout: () => void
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

export default function Chat({ token, user, onLogout }: Props) {
  const [servers, setServers] = useState<Server[]>([])
  const [activeServerId, setActiveServerId] = useState<string | null>(null)
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [onlineUsers, setOnlineUsers] = useState<User[]>([])
  const [text, setText] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false) // мобильное боковое меню
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [settingsChannel, setSettingsChannel] = useState<Channel | null>(null)

  // Вложение, готовое к отправке + статус загрузки
  const [pendingFile, setPendingFile] = useState<Attachment | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Голос
  const [voiceState, setVoiceState] = useState<VoiceState>({})
  const [voiceChannelId, setVoiceChannelId] = useState<string | null>(null)
  const { muted, toggleMute, micError, audioContainerRef } = useVoice(voiceChannelId, token)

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

  const bottomRef = useRef<HTMLDivElement>(null)

  const activeServer = servers.find((s) => s.id === activeServerId) ?? null
  const activeChannel = activeServer?.channels.find((c) => c.id === activeChannelId) ?? null
  const voiceChannelName = servers.flatMap((s) => s.channels).find((c) => c.id === voiceChannelId)?.name ?? ''
  const isOwner = !!activeServer && activeServer.ownerId === user.id
  const isAdmin = !!user.isAdmin
  const canManage = isOwner || isAdmin // владелец сервера или глобальный админ

  // 1) Сокет: онлайн + голос; грузим серверы
  useEffect(() => {
    const socket = connectSocket(token)
    socket.on('presence', (list: User[]) => setOnlineUsers(list))
    socket.on('voice_state', (state: VoiceState) => setVoiceState(state))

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
    return () => disconnectSocket()
  }, [token])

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
      if (msg.channelId === activeChannelId) setMessages((prev) => [...prev, msg])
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

  async function refreshServers(): Promise<Server[]> {
    const data = await api.getServers(token)
    setServers(data.servers)
    return data.servers
  }

  function selectServer(server: Server) {
    setActiveServerId(server.id)
    const firstText = server.channels.find((c) => c.type !== 'voice') ?? server.channels[0]
    setActiveChannelId(firstText?.id ?? null)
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
    <div className={'chat' + (sidebarOpen ? ' sidebar-open' : '')}>
      {/* Затемнение позади бокового меню (только на телефоне) */}
      <div className="mobile-overlay" onClick={() => setSidebarOpen(false)} />

      {/* Колонка серверов */}
      <aside className="servers-rail">
        {servers.map((s) => (
          <button
            key={s.id}
            className={'server-icon' + (s.id === activeServerId ? ' active' : '')}
            title={s.name}
            onClick={() => selectServer(s)}
          >
            {initial(s.name)}
          </button>
        ))}
        <button className="server-icon add" title="Создать или войти в сервер" onClick={() => openModal('server')}>
          +
        </button>
      </aside>

      {/* Колонка каналов */}
      <nav className="channels">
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
                    <div className="voice-member" key={m.socketId}>
                      <span className="vdot" />
                      {m.username}
                      {m.userId === user.id ? ' (ты)' : ''}
                    </div>
                  ))}
                </div>
              )
            }
            return (
              <div key={c.id} className="channel-row">
                <button
                  className={'channel' + (c.id === activeChannelId ? ' active' : '')}
                  onClick={() => {
                    setActiveChannelId(c.id)
                    setSidebarOpen(false)
                  }}
                >
                  <span className="hash">#</span>
                  {c.name}
                </button>
                {gear}
              </div>
            )
          })}
        </div>

        {/* Панель голосового статуса */}
        {voiceChannelId && (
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

        <div className="user-bar">
          <div className="avatar small" style={{ background: avatarColor(user.username) }}>
            {initial(user.username)}
          </div>
          <span className="me">{user.username}</span>
          {isAdmin && (
            <span className="admin-badge" title="Глобальный администратор">
              admin
            </span>
          )}
          {isAdmin && (
            <button className="logout" onClick={() => openModal('adminUsers')} title="Пользователи (модерация)">
              👥
            </button>
          )}
          <button className="logout" onClick={() => openModal('changePassword')} title="Сменить пароль">
            🔑
          </button>
          <button className="logout" onClick={onLogout} title="Выйти">
            ⎋
          </button>
        </div>
      </nav>

      {/* Основная область — сообщения */}
      <main className="main">
        <header className="channel-header">
          <button className="menu-btn" onClick={() => setSidebarOpen(true)} title="Каналы">
            ☰
          </button>
          <span className="hash">#</span>
          {activeChannel?.name ?? '—'}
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
                    <div className="avatar" style={{ background: avatarColor(m.author.username) }}>
                      {initial(m.author.username)}
                    </div>
                  )}
                  <div className="message-body">
                    {!grouped && (
                      <div className="message-head">
                        <span className="author">{m.author.username}</span>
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
              onChange={(e) => setText(e.target.value)}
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
      </main>

      {/* Колонка «в сети» */}
      <aside className="members">
        <div className="members-title">В сети — {onlineUsers.length}</div>
        {onlineUsers.map((u) => (
          <div className="member" key={u.id}>
            <div className="avatar small" style={{ background: avatarColor(u.username) }}>
              {initial(u.username)}
              <span className="online-dot" />
            </div>
            <span className="member-name">
              {u.username}
              {u.id === user.id ? ' (ты)' : ''}
            </span>
          </div>
        ))}
      </aside>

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

      {/* Сюда LiveKit добавляет невидимые аудио-элементы собеседников */}
      <div ref={audioContainerRef} style={{ display: 'none' }} />
    </div>
  )
}

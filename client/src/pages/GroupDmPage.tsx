import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import VoiceMessage from '../components/VoiceMessage'
import { Icon } from '../components/ui/Icon'
import { api, fileUrl } from '../lib/api'
import { downscaleImage } from '../lib/image'
import { formatDayLabel, formatTime, renderContent } from '../lib/format'
import { cx } from '../lib/ui'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type Attachment, type GroupDm, type GroupDmMessage } from '../app/AppData'
import { useIsMobile } from '../lib/useIsMobile'
import MessagesSidebar from './MessagesSidebar'
import './messages.css'

function mergeGroupMessage(list: GroupDmMessage[], delivered: GroupDmMessage) {
  const found = list.some(
    (message) => message.id === delivered.id || (!!delivered.clientId && message.clientId === delivered.clientId)
  )
  if (!found) return [...list, { ...delivered, delivery: 'sent' as const }]
  return list.map((message) =>
    message.id === delivered.id || (!!delivered.clientId && message.clientId === delivered.clientId)
      ? { ...delivered, delivery: 'sent' as const }
      : message
  )
}

export default function GroupDmPage() {
  const { groupId = '' } = useParams()
  const { token, user } = useAppCtx()
  const {
    socket,
    groupDms,
    sendGroupDm,
    markGroupDmRead,
    setActiveGroupDm,
    reloadGroupDms,
    nameOf,
    online,
  } = useAppData()
  const nav = useNavigate()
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
  const [pendingFile, setPendingFile] = useState<Attachment | null>(null)
  const [uploading, setUploading] = useState(false)
  const [sendError, setSendError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const restoreHeightRef = useRef<number | null>(null)
  const activeGroupRef = useRef(groupId)
  activeGroupRef.current = groupId

  useEffect(() => {
    let cancelled = false
    setGroupChecked(false)
    api
      .listGroupDms(token)
      .then((result) => {
        if (!cancelled) setFallbackGroup((result.groups || []).find((item: GroupDm) => item.id === groupId) || null)
      })
      .finally(() => !cancelled && setGroupChecked(true))
    return () => {
      cancelled = true
    }
  }, [groupId, token])

  useEffect(() => {
    if (!groupId) return
    let cancelled = false
    setActiveGroupDm(groupId)
    markGroupDmRead(groupId)
    setMessages([])
    setLoading(true)
    setError('')
    api
      .getGroupDmMessages(groupId, token)
      .then((result) => {
        if (cancelled) return
        setMessages(result.messages || [])
        setHasMore(!!result.hasMore)
        setNextCursor(result.nextCursor || null)
      })
      .catch(() => !cancelled && setError('Не удалось загрузить групповой чат'))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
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
      if (payload?.groupId === groupId) reloadGroupDms()
    }
    socket.on('group_dm_message', onMessage)
    socket.on('group_dm_update', onUpdate)
    return () => {
      socket.off('group_dm_message', onMessage)
      socket.off('group_dm_update', onUpdate)
    }
  }, [socket, groupId, user.id, markGroupDmRead, reloadGroupDms])

  useEffect(() => {
    if (!loading) bottomRef.current?.scrollIntoView()
  }, [loading])

  useLayoutEffect(() => {
    const element = listRef.current
    const oldHeight = restoreHeightRef.current
    if (!element || oldHeight === null) return
    element.scrollTop += element.scrollHeight - oldHeight
    restoreHeightRef.current = null
  }, [messages])

  async function loadOlder() {
    if (loading || loadingOlder || !hasMore || !nextCursor) return
    setLoadingOlder(true)
    try {
      const result = await api.getGroupDmMessages(groupId, token, nextCursor)
      if (activeGroupRef.current !== groupId) return
      restoreHeightRef.current = listRef.current?.scrollHeight ?? null
      setMessages((prev) => {
        const known = new Set(prev.map((message) => message.id))
        return [...(result.messages || []).filter((message: GroupDmMessage) => !known.has(message.id)), ...prev]
      })
      setHasMore(!!result.hasMore)
      setNextCursor(result.nextCursor || null)
    } catch {
      setError('Не удалось загрузить старые сообщения')
    } finally {
      setLoadingOlder(false)
    }
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setUploading(true)
    setSendError('')
    try {
      setPendingFile(await api.uploadFile(await downscaleImage(file), token))
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : 'Не удалось загрузить файл')
    } finally {
      setUploading(false)
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault()
    const openText = text.trim()
    if ((!openText && !pendingFile) || !group) return
    const clientId = `groupdm:${crypto.randomUUID()}`
    const optimistic: GroupDmMessage = {
      id: `pending:${clientId}`,
      clientId,
      groupId,
      senderId: user.id,
      content: openText,
      createdAt: new Date().toISOString(),
      attachmentUrl: pendingFile?.url ?? null,
      attachmentName: pendingFile?.name ?? null,
      attachmentType: pendingFile?.type ?? null,
      attachmentSize: pendingFile?.size ?? null,
      delivery: 'sending',
      sender: { id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl },
    }
    setMessages((prev) => [...prev, optimistic])
    setText('')
    setPendingFile(null)
    setSendError('')
    requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }))
    try {
      const delivered = await sendGroupDm(groupId, openText, pendingFile || undefined, clientId)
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

  async function leave() {
    if (!group || !window.confirm(`Выйти из группы «${group.name}»?`)) return
    try {
      await api.leaveGroupDm(group.id, token)
      reloadGroupDms()
      nav('/messages', { state: { tab: 'groups' } })
    } catch (reason) {
      window.alert(reason instanceof Error ? reason.message : 'Не удалось выйти из группы')
    }
  }

  if (!group && groupChecked) {
    return (
      <PageShell sidebar={isMobile ? undefined : <MessagesSidebar activeTab="groups" />} centerClassName="ms-center">
        <div className="ms-empty">Групповой чат не найден или вы больше не участник.</div>
      </PageShell>
    )
  }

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
    items.push(
      <div className={cx('gdm-row', own && 'own')} key={message.id}>
        {!own && <Avatar name={nameOf(message.sender)} url={message.sender.avatarUrl} size={32} online={online.has(message.senderId)} />}
        <div className="gdm-message">
          {!own && <div className="gdm-author">{nameOf(message.sender)}</div>}
          <div className="gdm-bubble">
            {message.content && <span>{renderContent(message.content)}</span>}
            {message.attachmentUrl && (image ? (
              <img src={fileUrl(message.attachmentUrl)} alt="" onClick={() => window.open(fileUrl(message.attachmentUrl!), '_blank')} />
            ) : audio ? (
              <VoiceMessage src={fileUrl(message.attachmentUrl)} />
            ) : (
              <a className="ms-file" href={fileUrl(message.attachmentUrl)} target="_blank" rel="noreferrer">
                <Icon name="link" size={15} /> {message.attachmentName || 'файл'}
              </a>
            ))}
            <span className="gdm-time">{formatTime(message.createdAt)}</span>
            {own && message.delivery === 'sending' && <Icon name="clock" size={12} />}
            {own && message.delivery === 'error' && <Icon name="retry" size={12} />}
          </div>
        </div>
      </div>
    )
  }

  const right = group ? (
    <div>
      <div className="ms-info-head">
        <Avatar name={group.name} size={64} />
        <div className="ms-info-name">{group.name}</div>
        <div className="ms-info-status">{group.members.length} участников</div>
      </div>
      <div className="ms-info-sec">Участники</div>
      <div className="gdm-members">
        {group.members.map((member) => (
          <div className="gdm-member" key={member.id}>
            <Avatar name={nameOf(member)} url={member.avatarUrl} size={32} online={online.has(member.id)} />
            <span>{nameOf(member)}</span>
            {member.id === group.ownerId && <small>создатель</small>}
          </div>
        ))}
      </div>
      <button className="gdm-leave" onClick={() => void leave()}>Выйти из группы</button>
    </div>
  ) : null

  return (
    <PageShell sidebar={isMobile ? undefined : <MessagesSidebar activeTab="groups" />} right={isMobile ? undefined : right} centerClassName="ms-center">
      <div className="ms-dlg">
        <div className="ms-dlg-head">
          {isMobile && <button className="ms-back" onClick={() => nav('/messages')} aria-label="Назад"><Icon name="chevron-left" size={22} /></button>}
          <Avatar name={group?.name || 'Группа'} size={40} />
          <div className="ms-dlg-meta">
            <div className="ms-dlg-name">{group?.name || 'Групповой чат'}</div>
            <div className="ms-dlg-status">{group?.members.length || 0} участников</div>
          </div>
          {isMobile && <button className="ms-icon-btn" title="Выйти из группы" onClick={() => void leave()}><Icon name="close" size={18} /></button>}
        </div>

        <div className="ms-scrollwrap">
          <div className="ms-msgs" ref={listRef} onScroll={(event) => { if (event.currentTarget.scrollTop < 100) void loadOlder() }}>
            {(loading || loadingOlder) && <div className="ms-history-state">{loading ? 'Загрузка чата…' : 'Загрузка старых сообщений…'}</div>}
            {error && <div className="ms-history-state error">{error}</div>}
            {!loading && messages.length === 0 && !error && <div className="ms-empty">Напишите первое сообщение группе 👋</div>}
            {items}
            <div ref={bottomRef} />
          </div>
        </div>

        <form className="ms-composer" onSubmit={send}>
          {pendingFile && (
            <div className="ms-attach">
              <Icon name="link" size={16} />
              <span className="ms-attach-name">{pendingFile.name}</span>
              <button type="button" className="ms-attach-x" onClick={() => setPendingFile(null)}><Icon name="close" size={14} /></button>
            </div>
          )}
          {sendError && <div className="ms-attach-err">{sendError}</div>}
          <div className="ms-comp-row">
            <input ref={fileRef} type="file" hidden onChange={upload} />
            <button type="button" className="ms-comp-ic" title="Прикрепить файл" disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Icon name="paperclip" size={20} />
            </button>
            <div className="ms-comp-field">
              <textarea
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={`Сообщение в «${group?.name || 'группу'}»`}
                rows={1}
                maxLength={2000}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    event.currentTarget.form?.requestSubmit()
                  }
                }}
              />
            </div>
            <button className="ms-send" type="submit" disabled={uploading || (!text.trim() && !pendingFile)} title="Отправить">
              <Icon name="send" size={20} />
            </button>
          </div>
        </form>
      </div>
    </PageShell>
  )
}

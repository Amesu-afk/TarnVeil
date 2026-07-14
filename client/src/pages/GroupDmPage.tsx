import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import PageShell from '../components/ui/PageShell'
import Avatar from '../components/ui/Avatar'
import VoiceMessage from '../components/VoiceMessage'
import MediaPicker, { type MediaTab } from '../components/MediaPicker'
import { Icon } from '../components/ui/Icon'
import Modal from '../components/ui/Modal'
import { api, fileUrl } from '../lib/api'
import { downscaleImage } from '../lib/image'
import { formatDayLabel, formatTime, isGifOnly, isEmojiOnly, renderContent } from '../lib/format'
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
    friends,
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
  // Открытая вкладка поповера композера (эмодзи/гифки/стикеры); null — закрыт
  const [pickerTab, setPickerTab] = useState<MediaTab | null>(null)
  const [sendError, setSendError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const restoreHeightRef = useRef<number | null>(null)
  const activeGroupRef = useRef(groupId)
  activeGroupRef.current = groupId
  // Был ли разрыв сокета — чтобы догрузить пропущенное только после реального реконнекта.
  const reconnectRef = useRef(false)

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
    // Догрузка пропущенного после реконнекта: socket.io не буферизует события за время разрыва,
    // поэтому сообщения, пришедшие пока сокета не было, в live-ленту не попадают. Перечитываем
    // последнюю страницу и вливаем недостающее по id.
    async function catchUp() {
      try {
        const result = await api.getGroupDmMessages(groupId, token)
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
    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('group_dm_message', onMessage)
    socket.on('group_dm_update', onUpdate)
    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('group_dm_message', onMessage)
      socket.off('group_dm_update', onUpdate)
    }
  }, [socket, groupId, token, user.id, markGroupDmRead, reloadGroupDms])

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

  async function deliver(openText: string, file: Attachment | null) {
    if ((!openText && !file) || !group) return
    const clientId = `groupdm:${crypto.randomUUID()}`
    const optimistic: GroupDmMessage = {
      id: `pending:${clientId}`,
      clientId,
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
      const delivered = await sendGroupDm(groupId, openText, file || undefined, clientId)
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
    const openText = text.trim()
    const file = pendingFile
    if (!openText && !file) return
    setText('')
    setPendingFile(null)
    await deliver(openText, file)
  }

  // Гифка/стикер из пикера уезжает сразу отдельным сообщением: в тексте только URL,
  // получатели рендерят его инлайн-анимацией (см. renderContent в lib/format).
  function sendGif(url: string) {
    setPickerTab(null)
    void deliver(url, null)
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

  async function handleUpdateGroup(e: FormEvent) {
    e.preventDefault()
    if (!group) return
    setIsUpdating(true)
    try {
      await api.updateGroupDm(group.id, { name: editName, avatarUrl: editAvatarUrl }, token)
      setSettingsOpen(false)
      reloadGroupDms()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsUpdating(false)
    }
  }

  async function handleAddMembers() {
    if (!group || selectedFriends.length === 0) return
    setIsUpdating(true)
    try {
      await api.addGroupDmMembers(group.id, selectedFriends, token)
      setAddMembersOpen(false)
      setSelectedFriends([])
      reloadGroupDms()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    } finally {
      setIsUpdating(false)
    }
  }

  async function handleRemoveMember(userId: string) {
    if (!group || !window.confirm('Удалить участника?')) return
    try {
      await api.removeGroupDmMember(group.id, userId, token)
      reloadGroupDms()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Ошибка')
    }
  }

  async function handleDeleteGroup() {
    if (!group || !window.confirm(`Удалить группу «${group.name}» навсегда?`)) return
    try {
      await api.deleteGroupDm(group.id, token)
      reloadGroupDms()
      nav('/messages', { state: { tab: 'groups' } })
    } catch (reason) {
      window.alert(reason instanceof Error ? reason.message : 'Не удалось удалить группу')
    }
  }

  async function uploadGroupAvatar(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) return alert('Файл слишком большой (до 5 МБ)')
    try {
      setIsUpdating(true)
      const res = await api.uploadFile(file, token)
      setEditAvatarUrl(res.url)
    } catch (err) {
      alert('Не удалось загрузить аватар')
    } finally {
      setIsUpdating(false)
    }
  }

  if (!group && groupChecked) {
    return (
      <PageShell sidebar={isMobile ? undefined : <MessagesSidebar activeTab="groups" />} centerClassName="ms-center">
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
    items.push(
      <div className={cx('gdm-row', own && 'own')} key={message.id}>
        {!own && <Avatar name={nameOf(message.sender)} url={message.sender.avatarUrl} size={32} online={online.has(message.senderId)} />}
        <div className="gdm-message">
          {!own && <div className="gdm-author">{nameOf(message.sender)}</div>}
          <div className={cx('gdm-bubble', !message.attachmentUrl && !!message.content && isGifOnly(message.content) && 'media-only', !message.attachmentUrl && !!message.content && isEmojiOnly(message.content) && 'emoji-only')}>
            {message.content && <span>{renderContent(message.content, membersMap, undefined, undefined, undefined, token)}</span>}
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

  const isOwner = group?.ownerId === user.id

  const right = group ? (
    <div>
      <div className="ms-info-head">
        <Avatar name={group.name} url={group.avatarUrl} size={64} />
        <div className="ms-info-name">{group.name}</div>
        <div className="ms-info-status">{group.members.length} участников</div>
        {isOwner && (
          <button className="gdm-action-btn" style={{ marginTop: 8, padding: '6px 12px', background: 'var(--bg-3)', borderRadius: 4, display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center' }} onClick={() => {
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
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1 }}>
              <Avatar name={nameOf(member)} url={member.avatarUrl} size={32} online={online.has(member.id)} />
              <span style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>{nameOf(member)}</span>
              {member.id === group.ownerId && <small>создатель</small>}
            </div>
            {isOwner && member.id !== user.id && (
              <button className="ms-icon-btn" onClick={() => handleRemoveMember(member.id)} title="Удалить">
                <Icon name="close" size={16} />
              </button>
            )}
          </div>
        ))}
      </div>
      <button className="gdm-leave" onClick={() => void leave()}>Выйти из группы</button>
      {isOwner && <button className="gdm-leave" style={{ color: 'var(--red)', marginTop: 8 }} onClick={() => void handleDeleteGroup()}>Удалить группу</button>}
    </div>
  ) : null

  return (
    <PageShell sidebar={isMobile ? undefined : <MessagesSidebar activeTab="groups" />} right={isMobile ? undefined : right} className="ms-dlg-shell" centerClassName="ms-center">
      <div className="ms-dlg">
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
          {pickerTab && (
            <MediaPicker
              tab={pickerTab}
              onTabChange={setPickerTab}
              onPickEmoji={(em) => setText((t) => t + em)}
              onPickGif={(gif) => sendGif(gif.url)}
              onClose={() => setPickerTab(null)}
            />
          )}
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
            <button className="ms-send" type="submit" disabled={uploading || (!text.trim() && !pendingFile)} title="Отправить">
              <Icon name="send" size={20} />
            </button>
          </div>
        </form>
      </div>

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
              <label style={{ display: 'block', marginBottom: 4, color: 'var(--fg-3)', fontSize: 12 }}>НАЗВАНИЕ</label>
              <input value={editName} onChange={e => setEditName(e.target.value)} required minLength={2} maxLength={50} style={{ width: '100%', padding: '8px 12px', background: 'var(--bg-1)', border: '1px solid var(--bg-3)', borderRadius: 4, color: 'var(--fg-1)' }} />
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
                  <label key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', cursor: 'pointer', background: 'var(--bg-3)', borderRadius: 4 }}>
                    <input type="checkbox" checked={selectedFriends.includes(f.id)} onChange={(e) => {
                      if (e.target.checked) {
                        if (group.members.length + selectedFriends.length >= 10) return alert('Максимум 10 участников')
                        setSelectedFriends(prev => [...prev, f.id])
                      } else {
                        setSelectedFriends(prev => prev.filter(id => id !== f.id))
                      }
                    }} />
                    <Avatar name={nameOf(f)} url={f.avatarUrl} size={32} online={online.has(f.id)} />
                    <span>{nameOf(f)}</span>
                  </label>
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
    </PageShell>
  )
}

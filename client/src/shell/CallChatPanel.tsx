import { useEffect, useRef, useState, type FormEvent } from 'react'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import { useAppCtx } from '../app/AppContext'
import { useAppData, type DMMessage, type PersonUser } from '../app/AppData'
import { api } from '../lib/api'
import { decryptList } from '../lib/e2ee'
import { applyMessageUpdate, mergeDelivered, newDmClientId, withDeliveryFromRead } from '../lib/dmMessages'
import { formatTime } from '../lib/format'
import { cx } from '../lib/ui'

interface Props {
  peer: PersonUser
  open: boolean
  onClose: () => void
}

export default function CallChatPanel({ peer, open, onClose }: Props) {
  const { token, user } = useAppCtx()
  const { socket, sendDm, markDmRead, setActiveDm, nameOf } = useAppData()
  const [messages, setMessages] = useState<DMMessage[]>([])
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)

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
        }
      })
      .catch(() => {
        if (!cancelled) setError('Не удалось загрузить чат')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      setActiveDm(null)
    }
  }, [open, peer.id, token, user.id, markDmRead, setActiveDm])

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
    }
    socket.on('dm_message', onMessage)
    socket.on('dm_message_updated', onUpdated)
    return () => {
      socket.off('dm_message', onMessage)
      socket.off('dm_message_updated', onUpdated)
    }
  }, [open, socket, peer.id, user.id, markDmRead])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, loading])

  async function send(event: FormEvent) {
    event.preventDefault()
    const content = text.trim()
    if (!content) return
    const clientId = newDmClientId()
    const optimistic: DMMessage = {
      id: `pending:${clientId}`,
      clientId,
      content,
      createdAt: new Date().toISOString(),
      senderId: user.id,
      recipientId: peer.id,
      delivery: 'sending',
      sender: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
      recipient: peer,
    }
    setMessages((current) => [...current, optimistic])
    setText('')
    setError('')
    try {
      const delivered = await sendDm(peer, content, undefined, undefined, clientId)
      setMessages((current) => mergeDelivered(current, delivered))
    } catch (reason) {
      setMessages((current) =>
        current.map((message) =>
          message.clientId === clientId ? { ...message, delivery: 'error' as const } : message
        )
      )
      setError(reason instanceof Error ? reason.message : 'Не удалось отправить сообщение')
    }
  }

  return (
    <div
      className={cx('cs-chat-overlay', open && 'open')}
      aria-hidden={!open}
      onClick={open ? onClose : undefined}
    >
      <section
        className="cs-chat-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`Чат с ${nameOf(peer)}`}
        onClick={(event) => event.stopPropagation()}
      >
        <span className="cs-chat-grab" aria-hidden="true" />
        <header className="cs-chat-head">
          <Avatar name={nameOf(peer)} url={peer.avatarUrl} size={36} />
          <div>
            <b>{nameOf(peer)}</b>
            <span>Чат во время звонка</span>
          </div>
          <button type="button" onClick={onClose} aria-label="Закрыть чат">
            <Icon name="close" size={19} />
          </button>
        </header>

        <div className="cs-chat-messages" aria-live="polite">
          {loading && <div className="cs-chat-state">Загружаем сообщения…</div>}
          {!loading && messages.length === 0 && <div className="cs-chat-state">Сообщений пока нет</div>}
          {messages.slice(-50).map((message) => {
            const mine = message.senderId === user.id
            return (
              <div className={cx('cs-chat-message', mine && 'mine')} key={message.id}>
                <div className="cs-chat-bubble">
                  {message.deletedAt ? (
                    <i>Сообщение удалено</i>
                  ) : (
                    <>
                      {message.content && <span>{message.content}</span>}
                      {message.attachmentName && <small>📎 {message.attachmentName}</small>}
                    </>
                  )}
                </div>
                <span className="cs-chat-time">
                  {formatTime(message.createdAt)}
                  {message.delivery === 'sending' && ' · отправка…'}
                  {message.delivery === 'error' && ' · ошибка'}
                </span>
              </div>
            )
          })}
          <div ref={bottomRef} />
        </div>

        {error && <div className="cs-chat-error">{error}</div>}
        <form className="cs-chat-compose" onSubmit={send}>
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Сообщение…"
            autoFocus={open}
          />
          <button type="submit" disabled={!text.trim()} aria-label="Отправить">
            <Icon name="send" size={19} />
          </button>
        </form>
      </section>
    </div>
  )
}

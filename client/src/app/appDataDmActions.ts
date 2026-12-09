import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { Socket } from 'socket.io-client'
import { api } from '../lib/net/api'
import { encryptDmContent, decryptList } from '../lib/crypto/e2ee'
import type { Attachment, Conversation, DMMessage, PersonUser } from './AppData'

// Не «попробуйте ещё раз»: повтор ничего не изменит, пока ключа на устройстве нет.
// И не «войдите заново с паролем» — у гостя пароль случайный, он его не знает.
const NO_LOCAL_KEY_MESSAGE =
  'Ключ шифрования на этом устройстве недоступен. Сообщение не отправлено, чтобы оно не ушло открытым текстом.'

// Зависимости действий лички: сокет соединения, токен, сеттеры списка
// диалогов и непрочитанного и ref'ы активного диалога и троттлинга typing.
export interface AppDataDmActionsDeps {
  socket: Socket | null
  token: string
  setConversations: Dispatch<SetStateAction<Conversation[]>>
  setUnreadDms: Dispatch<SetStateAction<Record<string, number>>>
  setUnreadSecretDms: Dispatch<SetStateAction<Record<string, number>>>
  activeDmRef: { current: string | null }
  typingSentRef: { current: number }
}

// Действия лички: отправка/правка/удаление с E2EE-логикой потоков, отметка
// о прочтении, активный диалог и троттлинг индикатора «печатает».
// Вынесены из AppDataProvider; сокет создаёт провайдер и отдаёт его здесь.
export function useAppDataDmActions(deps: AppDataDmActionsDeps) {
  const {
    socket,
    token,
    setConversations,
    setUnreadDms,
    setUnreadSecretDms,
    activeDmRef,
    typingSentRef,
  } = deps

  const sendDm = useCallback(
    async (
      peer: PersonUser,
      content: string,
      attachment?: Attachment,
      attachmentKey?: string,
      clientId?: string,
      replyToId?: string,
      thread: 'main' | 'secret' = 'main',
      forceEncrypted = false
    ): Promise<DMMessage> => {
      const text = content.trim()
      if (!text && !attachment) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      // Обычный чат — облачный: текст уходит как есть, сервер шифрует его at-rest,
      // поэтому превью ссылок работают. Секретный поток — всегда E2EE и fail-closed:
      // без общего ключа сообщение не отправляется вовсе, а не ложится открытым.
      // attachmentKey — ключ уже зашифрованного файла старого E2EE-сообщения: его
      // конверт обязан остаться зашифрованным в любом потоке.
      let payload = text
      if (thread === 'secret' || attachmentKey || forceEncrypted) {
        const envelope = attachmentKey ? JSON.stringify({ t: text, fk: attachmentKey }) : text
        const outcome = await encryptDmContent(peer.id, envelope, thread)
        if (!outcome.ok || !outcome.encrypted) {
          throw new Error(
            thread === 'secret'
              ? 'Секретный чат недоступен: у собеседника нет ключа сквозного шифрования'
              : outcome.ok && outcome.reason === 'peer-key-unavailable'
                ? 'Ключ собеседника сейчас недоступен. Сообщение не отправлено, чтобы оно не ушло открытым текстом.'
                : NO_LOCAL_KEY_MESSAGE
          )
        }
        payload = outcome.content
      }
      const localId = clientId || `dm:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`
      const delivered = await new Promise<DMMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'dm_send',
          {
            clientId: localId,
            recipientId: peer.id,
            thread,
            content: payload,
            attachment: attachment ?? undefined,
            replyToId: replyToId || undefined,
          },
          async (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: DMMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил отправку'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось отправить сообщение'))
            const [openMessage] = await decryptList(peer.id, [result.message], thread)
            resolve({ ...openMessage, delivery: 'sent' })
          }
        )
      })
      setConversations((prev) => [
        {
          user: peer,
          thread,
          lastMessageId: delivered.id,
          lastContent: text,
          lastAt: delivered.createdAt,
          lastAttachmentUrl: delivered.attachmentUrl,
          lastAttachmentName: delivered.attachmentName,
          lastAttachmentType: delivered.attachmentType,
        },
        ...prev.filter((c) => !(c.user.id === peer.id && c.thread === thread)),
      ])
      return delivered
    },
    [socket, setConversations]
  )
  const editDm = useCallback(
    async (peer: PersonUser, messageId: string, content: string, thread: 'main' | 'secret' = 'main'): Promise<DMMessage> => {
      const text = content.trim()
      if (!text) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      // В секретном потоке правка тоже обязана остаться E2EE: сервер отклонит
      // открытый текст, поэтому не пытаемся «сначала отправить, потом разберёмся».
      let payload = text
      if (thread === 'secret') {
        const outcome = await encryptDmContent(peer.id, text, 'secret')
        if (!outcome.ok || !outcome.encrypted) {
          throw new Error('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования')
        }
        payload = outcome.content
      }
      return new Promise<DMMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'dm_edit',
          { messageId, content: payload },
          async (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: DMMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил изменение'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось изменить сообщение'))
            const [openMessage] = await decryptList(peer.id, [result.message], thread)
            resolve({ ...openMessage, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const deleteDm = useCallback(
    async (peer: PersonUser, messageId: string): Promise<DMMessage> => {
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      return new Promise<DMMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'dm_delete',
          { messageId },
          async (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: DMMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил удаление'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось удалить сообщение'))
            const [openMessage] = await decryptList(
              peer.id,
              [result.message],
              result.message.thread === 'secret' ? 'secret' : 'main'
            )
            resolve({ ...openMessage, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const markDmRead = useCallback(
    (userId: string, thread: 'main' | 'secret' = 'main') => {
      api.markRead(thread === 'secret' ? 'dm_secret' : 'dm', userId, token).catch(() => {})
      const clear = (setter: typeof setUnreadDms) =>
        setter((prev) => {
          if (!prev[userId]) return prev
          const n = { ...prev }
          delete n[userId]
          return n
        })
      if (thread === 'secret') clear(setUnreadSecretDms)
      else clear(setUnreadDms)
    },
    [token, setUnreadDms, setUnreadSecretDms]
  )
  const setActiveDm = useCallback((userId: string | null) => {
    activeDmRef.current = userId
  }, [activeDmRef])
  const notifyDmTyping = useCallback(
    (userId: string, thread: 'main' | 'secret' = 'main') => {
      const now = Date.now()
      if (now - typingSentRef.current < 2500) return
      typingSentRef.current = now
      socket?.emit('dm_typing', { toUserId: userId, thread })
    },
    [socket, typingSentRef]
  )

  return {
    sendDm,
    editDm,
    deleteDm,
    markDmRead,
    setActiveDm,
    notifyDmTyping,
  }
}

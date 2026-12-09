import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { Socket } from 'socket.io-client'
import { api } from '../lib/net/api'
import type { Attachment, GroupDm, GroupDmMessage } from './AppData'

// Зависимости действий групповых личек: сокет соединения, токен, сеттеры
// списка групп и непрочитанного и ref'ы активной группы и троттлинга typing.
export interface AppDataGroupDmActionsDeps {
  socket: Socket | null
  token: string
  setGroupDms: Dispatch<SetStateAction<GroupDm[]>>
  setUnreadGroupDms: Dispatch<SetStateAction<Record<string, number>>>
  activeGroupDmRef: { current: string | null }
  groupTypingSentRef: { current: number }
}

// Действия групповых личек: отправка/правка/удаление, отметка о прочтении,
// активная группа и троттлинг индикатора «печатает». Вынесены из
// AppDataProvider; сокет создаёт провайдер и отдаёт его здесь.
export function useAppDataGroupDmActions(deps: AppDataGroupDmActionsDeps) {
  const {
    socket,
    token,
    setGroupDms,
    setUnreadGroupDms,
    activeGroupDmRef,
    groupTypingSentRef,
  } = deps

  const sendGroupDm = useCallback(
    async (
      groupId: string,
      content: string,
      attachment?: Attachment,
      clientId?: string,
      replyToId?: string
    ): Promise<GroupDmMessage> => {
      const text = content.trim()
      if (!text && !attachment) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      const localId = clientId || `groupdm:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`
      return new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'group_dm_send',
          { groupId, content: text, attachment: attachment ?? undefined, clientId: localId, replyToId },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил отправку'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось отправить сообщение'))
            resolve({ ...result.message, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const editGroupDm = useCallback(
    async (messageId: string, content: string): Promise<GroupDmMessage> => {
      const text = content.trim()
      if (!text) throw new Error('Пустое сообщение')
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      return new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'group_dm_edit',
          { messageId, content: text },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил изменение'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось изменить сообщение'))
            resolve({ ...result.message, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const deleteGroupDm = useCallback(
    async (messageId: string): Promise<GroupDmMessage> => {
      if (!socket?.connected) throw new Error('Нет соединения с сервером')
      return new Promise<GroupDmMessage>((resolve, reject) => {
        socket.timeout(15_000).emit(
          'group_dm_delete',
          { messageId },
          (timeoutError: Error | null, result?: { ok: boolean; error?: string; message?: GroupDmMessage }) => {
            if (timeoutError) return reject(new Error('Сервер не подтвердил удаление'))
            if (!result?.ok || !result.message) return reject(new Error(result?.error || 'Не удалось удалить сообщение'))
            resolve({ ...result.message, delivery: 'sent' })
          }
        )
      })
    },
    [socket]
  )
  const markGroupDmRead = useCallback(
    (groupId: string) => {
      api.markGroupDmRead(groupId, token).catch(() => {})
      setUnreadGroupDms((prev) => {
        if (!prev[groupId]) return prev
        const next = { ...prev }
        delete next[groupId]
        return next
      })
      setGroupDms((prev) => prev.map((group) => (group.id === groupId ? { ...group, unreadCount: 0 } : group)))
    },
    [token, setUnreadGroupDms, setGroupDms]
  )
  const setActiveGroupDm = useCallback((groupId: string | null) => {
    activeGroupDmRef.current = groupId
  }, [activeGroupDmRef])
  // Отдельный счётчик от лички: иначе печать в одном чате глушила бы событие в другом,
  // если переключиться между ними быстрее окна троттлинга.
  const notifyGroupDmTyping = useCallback(
    (groupId: string) => {
      const now = Date.now()
      if (now - groupTypingSentRef.current < 2500) return
      groupTypingSentRef.current = now
      socket?.emit('group_dm_typing', { groupId })
    },
    [socket, groupTypingSentRef]
  )

  return {
    sendGroupDm,
    editGroupDm,
    deleteGroupDm,
    markGroupDmRead,
    setActiveGroupDm,
    notifyGroupDmTyping,
  }
}

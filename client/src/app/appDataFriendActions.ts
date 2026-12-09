import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { api } from '../lib/net/api'
import type { FriendActionResult } from './AppData'

export type AppDataLoader = (signal?: AbortSignal) => Promise<void>

// Зависимости действий с друзьями: токен сессии, сеттер избранного и
// загрузчики списков друзей/заявок из useAppDataLoaders.
export interface AppDataFriendActionsDeps {
  token: string
  setFavorites: Dispatch<SetStateAction<Set<string>>>
  loadFriends: AppDataLoader
  loadRequests: AppDataLoader
}

// Действия с друзьями и избранным: заявки в друзья, принятие/отклонение,
// удаление друга, оптимистичное избранное и удаление переписки.
// Вынесены из AppDataProvider; состояние и загрузка списков остаются
// в провайдере и приходят через deps. Не путать с hooks/useFriendActions —
// тот держит UI-состояние страниц и зовёт эти действия через контекст.
export function useAppDataFriendActions(deps: AppDataFriendActionsDeps) {
  const { token, setFavorites, loadFriends, loadRequests } = deps

  // Оптимистично переключаем сразу; запрос к серверу — в фоне. Ответный favorites_update
  // прилетит и на этот же таб (лишний, но безобидный refetchFavorites — Set уже совпадает).
  const toggleFavorite = useCallback(
    (id: string) => {
      setFavorites((prev) => {
        const isFav = prev.has(id)
        const next = new Set(prev)
        if (isFav) next.delete(id)
        else next.add(id)
        ;(isFav ? api.removeFavorite(id, token) : api.addFavorite(id, token)).catch(() => {})
        return next
      })
    },
    [token, setFavorites]
  )

  const addFriend = useCallback(
    async (name: string): Promise<{ ok: boolean; message: string }> => {
      const n = name.trim()
      if (!n) return { ok: false, message: '' }
      try {
        const res = await api.sendFriendRequest(n, token)
        await Promise.all([loadFriends(), loadRequests()])
        return {
          ok: true,
          message: res.status === 'accepted' ? `Теперь вы друзья с ${n} ✓` : `Заявка отправлена: ${n} ✓`,
        }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось' }
      }
    },
    [token, loadFriends, loadRequests]
  )
  const acceptRequest = useCallback(
    async (id: string): Promise<FriendActionResult> => {
      try {
        await api.acceptFriendRequest(id, token)
        await Promise.all([loadFriends(), loadRequests()])
        return { ok: true }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось принять заявку' }
      }
    },
    [token, loadFriends, loadRequests]
  )
  const declineRequest = useCallback(
    async (id: string): Promise<FriendActionResult> => {
      try {
        await api.declineFriendRequest(id, token)
        await loadRequests()
        return { ok: true }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось отклонить заявку' }
      }
    },
    [token, loadRequests]
  )
  const removeFriend = useCallback(
    async (id: string): Promise<FriendActionResult> => {
      try {
        await api.removeFriend(id, token)
        await loadFriends()
        return { ok: true }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : 'Не удалось удалить друга' }
      }
    },
    [token, loadFriends]
  )
  const deleteDmConversation = useCallback(
    async (id: string, thread?: 'main' | 'secret') => {
      // Сервер сам шлёт `dm_conversation_deleted` обоим — он же чистит локальный state.
      // Здесь только дергаем эндпоинт; ошибку пробрасываем наружу, чтобы UI показал alert.
      await api.deleteDmConversation(id, token, thread)
    },
    [token]
  )

  return {
    toggleFavorite,
    addFriend,
    acceptRequest,
    declineRequest,
    removeFriend,
    deleteDmConversation,
  }
}

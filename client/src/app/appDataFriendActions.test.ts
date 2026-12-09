// @vitest-environment jsdom
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useAppDataFriendActions } from './appDataFriendActions'

const mockSendFriendRequest = vi.fn()
const mockAcceptFriendRequest = vi.fn()
const mockDeclineFriendRequest = vi.fn()
const mockRemoveFriend = vi.fn()
const mockDeleteDmConversation = vi.fn()
const mockAddFavorite = vi.fn()
const mockRemoveFavorite = vi.fn()

vi.mock('../lib/net/api', () => ({
  api: {
    sendFriendRequest: (...args: unknown[]) => mockSendFriendRequest(...args),
    acceptFriendRequest: (...args: unknown[]) => mockAcceptFriendRequest(...args),
    declineFriendRequest: (...args: unknown[]) => mockDeclineFriendRequest(...args),
    removeFriend: (...args: unknown[]) => mockRemoveFriend(...args),
    deleteDmConversation: (...args: unknown[]) => mockDeleteDmConversation(...args),
    addFavorite: (...args: unknown[]) => mockAddFavorite(...args),
    removeFavorite: (...args: unknown[]) => mockRemoveFavorite(...args),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockSendFriendRequest.mockResolvedValue({ status: 'pending' })
  mockAcceptFriendRequest.mockResolvedValue({})
  mockDeclineFriendRequest.mockResolvedValue({})
  mockRemoveFriend.mockResolvedValue({})
  mockDeleteDmConversation.mockResolvedValue({})
  mockAddFavorite.mockResolvedValue({})
  mockRemoveFavorite.mockResolvedValue({})
})

afterEach(cleanup)

function stateful<T>(initial: T): { set: Dispatch<SetStateAction<T>>; get: () => T } {
  let state = initial
  const set = ((updater: T | ((prev: T) => T)) => {
    state = typeof updater === 'function' ? (updater as (prev: T) => T)(state) : updater
  }) as Dispatch<SetStateAction<T>>
  return { set, get: () => state }
}

function draw(initialFavorites: string[] = []) {
  const favorites = stateful<Set<string>>(new Set(initialFavorites))
  const loadFriends = vi.fn(async () => {})
  const loadRequests = vi.fn(async () => {})
  const view = renderHook(() =>
    useAppDataFriendActions({ token: 'test-token', setFavorites: favorites.set, loadFriends, loadRequests })
  )
  return { actions: view.result.current, favorites, loadFriends, loadRequests }
}

describe('useAppDataFriendActions', () => {
  it('addFriend: пустое имя — отказ без запроса; pending и accepted дают разные тексты и перезагружают списки', async () => {
    const { actions, loadFriends, loadRequests } = draw()

    await expect(actions.addFriend('  ')).resolves.toEqual({ ok: false, message: '' })
    expect(mockSendFriendRequest).not.toHaveBeenCalled()

    await expect(actions.addFriend(' bob ')).resolves.toEqual({ ok: true, message: 'Заявка отправлена: bob ✓' })
    expect(mockSendFriendRequest).toHaveBeenCalledWith('bob', 'test-token')
    expect(loadFriends).toHaveBeenCalled()
    expect(loadRequests).toHaveBeenCalled()

    mockSendFriendRequest.mockResolvedValueOnce({ status: 'accepted' })
    await expect(actions.addFriend('bob')).resolves.toEqual({ ok: true, message: 'Теперь вы друзья с bob ✓' })
  })

  it('addFriend: ошибка сервера показывается пользователю как есть', async () => {
    mockSendFriendRequest.mockRejectedValueOnce(new Error('Такого пользователя нет'))
    const { actions } = draw()
    await expect(actions.addFriend('ghost')).resolves.toEqual({ ok: false, message: 'Такого пользователя нет' })
  })

  it('acceptRequest перезагружает оба списка; непонятная ошибка — общий текст', async () => {
    const { actions, loadFriends, loadRequests } = draw()

    await expect(actions.acceptRequest('r1')).resolves.toEqual({ ok: true })
    expect(mockAcceptFriendRequest).toHaveBeenCalledWith('r1', 'test-token')
    expect(loadFriends).toHaveBeenCalled()
    expect(loadRequests).toHaveBeenCalled()

    mockAcceptFriendRequest.mockRejectedValueOnce('boom')
    await expect(actions.acceptRequest('r2')).resolves.toEqual({ ok: false, message: 'Не удалось принять заявку' })
  })

  it('declineRequest перезагружает только заявки', async () => {
    const { actions, loadFriends, loadRequests } = draw()

    await expect(actions.declineRequest('r1')).resolves.toEqual({ ok: true })
    expect(mockDeclineFriendRequest).toHaveBeenCalledWith('r1', 'test-token')
    expect(loadRequests).toHaveBeenCalledTimes(1)
    expect(loadFriends).not.toHaveBeenCalled()

    mockDeclineFriendRequest.mockRejectedValueOnce('boom')
    await expect(actions.declineRequest('r2')).resolves.toEqual({ ok: false, message: 'Не удалось отклонить заявку' })
  })

  it('removeFriend перезагружает друзей; ошибка — общий текст', async () => {
    const { actions, loadFriends } = draw()

    await expect(actions.removeFriend('u2')).resolves.toEqual({ ok: true })
    expect(mockRemoveFriend).toHaveBeenCalledWith('u2', 'test-token')
    expect(loadFriends).toHaveBeenCalledTimes(1)

    mockRemoveFriend.mockRejectedValueOnce('boom')
    await expect(actions.removeFriend('u3')).resolves.toEqual({ ok: false, message: 'Не удалось удалить друга' })
  })

  it('toggleFavorite оптимистично переключает Set и зовёт сервер в фоне', () => {
    const { actions, favorites } = draw(['u1'])

    act(() => { actions.toggleFavorite('u2') })
    expect(favorites.get()).toEqual(new Set(['u1', 'u2']))
    expect(mockAddFavorite).toHaveBeenCalledWith('u2', 'test-token')

    act(() => { actions.toggleFavorite('u1') })
    expect(favorites.get()).toEqual(new Set(['u2']))
    expect(mockRemoveFavorite).toHaveBeenCalledWith('u1', 'test-token')
  })

  it('deleteDmConversation дергает эндпоинт и пробрасывает ошибку наружу', async () => {
    const { actions } = draw()

    await actions.deleteDmConversation('u2', 'secret')
    expect(mockDeleteDmConversation).toHaveBeenCalledWith('u2', 'test-token', 'secret')

    mockDeleteDmConversation.mockRejectedValueOnce(new Error('Не удалось удалить переписку'))
    await expect(actions.deleteDmConversation('u2')).rejects.toThrow('Не удалось удалить переписку')
  })
})

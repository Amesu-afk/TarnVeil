// @vitest-environment jsdom
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useAppDataLoaders, type AppDataLoadersDeps } from './appDataLoaders'
import type {
  Announcement,
  Community,
  Conversation,
  FriendRequest,
  GroupDm,
  PersonUser,
  SecurityAlert,
} from './AppData'

const mockListFriends = vi.fn()
const mockListBlocks = vi.fn()
const mockListFriendRequests = vi.fn()
const mockGetNicknames = vi.fn()
const mockListConversations = vi.fn()
const mockListGroupDms = vi.fn()
const mockGetServers = vi.fn()
const mockListAnnouncements = vi.fn()
const mockListSecurityAlerts = vi.fn()
const mockGetFavorites = vi.fn()
const mockAddFavorite = vi.fn()
const mockDecryptDmContent = vi.fn(async (_peerId: string, content: string) => content)

vi.mock('../lib/net/api', () => ({
  api: {
    listFriends: (...args: unknown[]) => mockListFriends(...args),
    listBlocks: (...args: unknown[]) => mockListBlocks(...args),
    listFriendRequests: (...args: unknown[]) => mockListFriendRequests(...args),
    getNicknames: (...args: unknown[]) => mockGetNicknames(...args),
    listConversations: (...args: unknown[]) => mockListConversations(...args),
    listGroupDms: (...args: unknown[]) => mockListGroupDms(...args),
    getServers: (...args: unknown[]) => mockGetServers(...args),
    listAnnouncements: (...args: unknown[]) => mockListAnnouncements(...args),
    listSecurityAlerts: (...args: unknown[]) => mockListSecurityAlerts(...args),
    getFavorites: (...args: unknown[]) => mockGetFavorites(...args),
    addFavorite: (...args: unknown[]) => mockAddFavorite(...args),
  },
}))

vi.mock('../lib/crypto/e2ee', () => ({
  decryptDmContent: (...args: unknown[]) => mockDecryptDmContent(...(args as [string, string])),
}))

beforeEach(() => {
  localStorage.clear()
  mockDecryptDmContent.mockClear()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function stateful<T>(initial: T): { set: Dispatch<SetStateAction<T>>; get: () => T } {
  let state = initial
  const set = ((updater: T | ((prev: T) => T)) => {
    state = typeof updater === 'function' ? (updater as (prev: T) => T)(state) : updater
  }) as Dispatch<SetStateAction<T>>
  return { set, get: () => state }
}

const peer: PersonUser = { id: 'u2', username: 'bob', displayName: 'Боб', avatarUrl: null }

function makeDeps() {
  const friends = stateful<PersonUser[]>([])
  const blockedIds = stateful<Set<string>>(new Set())
  const incoming = stateful<FriendRequest[]>([])
  const outgoing = stateful<FriendRequest[]>([])
  const nicknames = stateful<Record<string, string>>({})
  const conversations = stateful<Conversation[]>([])
  const groupDms = stateful<GroupDm[]>([])
  const unreadGroupDms = stateful<Record<string, number>>({})
  const servers = stateful<Community[]>([])
  const announcements = stateful<Announcement[]>([])
  const seenAnnouncementsAt = stateful<number>(0)
  const securityAlerts = stateful<SecurityAlert[]>([])
  const seenSecurityAlertsAt = stateful<number>(0)
  const favorites = stateful<Set<string>>(new Set())
  const failLoad = vi.fn()
  const clearLoad = vi.fn()
  const markLoaded = vi.fn()
  const deps: AppDataLoadersDeps = {
    token: 'test-token',
    setFriends: friends.set,
    setBlockedIds: blockedIds.set,
    setIncoming: incoming.set,
    setOutgoing: outgoing.set,
    setNicknames: nicknames.set,
    setConversations: conversations.set,
    setGroupDms: groupDms.set,
    setUnreadGroupDms: unreadGroupDms.set,
    setServers: servers.set,
    setAnnouncements: announcements.set,
    setSeenAnnouncementsAt: seenAnnouncementsAt.set,
    setSecurityAlerts: securityAlerts.set,
    setSeenSecurityAlertsAt: seenSecurityAlertsAt.set,
    setFavorites: favorites.set,
    failLoad,
    clearLoad,
    markLoaded,
  }
  return {
    deps,
    failLoad,
    clearLoad,
    markLoaded,
    friends,
    blockedIds,
    conversations,
    groupDms,
    unreadGroupDms,
    servers,
    announcements,
    seenAnnouncementsAt,
    favorites,
  }
}

function draw() {
  const ctx = makeDeps()
  const view = renderHook(() => useAppDataLoaders(ctx.deps))
  return { ...ctx, loaders: view.result.current }
}

describe('useAppDataLoaders', () => {
  it('loadFriends кладёт список и снимает отметку о сбое; ошибка без отмены — failLoad, с отменой — нет', async () => {
    mockListFriends.mockResolvedValueOnce({ friends: [peer] })
    const { loaders, friends, clearLoad, failLoad } = draw()

    await act(async () => { await loaders.loadFriends() })
    expect(friends.get()).toEqual([peer])
    expect(clearLoad).toHaveBeenCalledWith('friends')
    expect(failLoad).not.toHaveBeenCalled()

    mockListFriends.mockRejectedValueOnce(new Error('сеть упала'))
    await act(async () => { await loaders.loadFriends() })
    expect(failLoad).toHaveBeenCalledWith('friends')

    failLoad.mockClear()
    const controller = new AbortController()
    controller.abort()
    mockListFriends.mockRejectedValueOnce(new Error('aborted'))
    await act(async () => { await loaders.loadFriends(controller.signal) })
    expect(failLoad).not.toHaveBeenCalled()
  })

  it('loadConversations расшифровывает превью, нормализует поток и отмечает загрузку', async () => {
    mockListConversations.mockResolvedValueOnce({
      conversations: [
        { user: peer, thread: 'secret', lastContent: 'зашифровано', lastMessageId: 'm1', lastAt: '2026-12-09T10:00:00.000Z' },
        { user: { id: 'u3', username: 'eve' }, lastContent: 'обычно', lastMessageId: 'm2', lastAt: '2026-12-09T09:00:00.000Z' },
      ],
    })
    const { loaders, conversations, clearLoad, markLoaded } = draw()

    await act(async () => { await loaders.loadConversations() })
    expect(conversations.get().map((c) => c.thread)).toEqual(['secret', 'main'])
    expect(mockDecryptDmContent).toHaveBeenCalledWith('u2', 'зашифровано', 'secret')
    expect(clearLoad).toHaveBeenCalledWith('conversations')
    expect(markLoaded).toHaveBeenCalledWith('conversations')
  })

  it('loadGroupDms собирает карту непрочитанных только из групп с unreadCount > 0', async () => {
    const g1: GroupDm = {
      id: 'g1', name: 'Первая', ownerId: 'u2',
      createdAt: '2026-12-09T09:00:00.000Z', updatedAt: '2026-12-09T09:00:00.000Z',
      members: [peer], unreadCount: 2, lastMessage: null,
    }
    const g2: GroupDm = { ...g1, id: 'g2', name: 'Вторая', unreadCount: 0 }
    mockListGroupDms.mockResolvedValueOnce({ groups: [g1, g2] })
    const { loaders, groupDms, unreadGroupDms, clearLoad } = draw()

    await act(async () => { await loaders.loadGroupDms() })
    expect(groupDms.get()).toEqual([g1, g2])
    expect(unreadGroupDms.get()).toEqual({ g1: 2 })
    expect(clearLoad).toHaveBeenCalledWith('groupDms')
  })

  it('loadServers при успехе отмечает загрузку, при ошибке — нет', async () => {
    const community: Community = { id: 's1', name: 'Клуб', ownerId: 'u2', channels: [], members: [peer] }
    mockGetServers.mockResolvedValueOnce({ servers: [community] })
    const { loaders, servers, clearLoad, markLoaded, failLoad } = draw()

    await act(async () => { await loaders.loadServers() })
    expect(servers.get()).toEqual([community])
    expect(markLoaded).toHaveBeenCalledWith('servers')
    expect(clearLoad).toHaveBeenCalledWith('servers')

    markLoaded.mockClear()
    mockGetServers.mockRejectedValueOnce(new Error('сеть упала'))
    await act(async () => { await loaders.loadServers() })
    expect(markLoaded).not.toHaveBeenCalled()
    expect(failLoad).toHaveBeenCalledWith('servers')
  })

  it('loadAnnouncements кладёт список и курсор seenAt', async () => {
    const announcement: Announcement = { id: 'a1', title: 'Новость', body: 'Текст', createdAt: '2026-12-09T10:00:00.000Z', createdBy: 'admin' }
    mockListAnnouncements.mockResolvedValueOnce({ announcements: [announcement], seenAt: '2026-12-09T11:00:00.000Z' })
    const { loaders, announcements, seenAnnouncementsAt } = draw()

    await act(async () => { await loaders.loadAnnouncements() })
    expect(announcements.get()).toEqual([announcement])
    expect(seenAnnouncementsAt.get()).toBe(new Date('2026-12-09T11:00:00.000Z').getTime())
  })

  it('loadFavorites мигрирует localStorage-избранное на сервер только когда сервер пуст', async () => {
    localStorage.setItem('favorites', JSON.stringify(['u9', 'u10']))
    mockGetFavorites
      .mockResolvedValueOnce({ favorites: [] })
      .mockResolvedValueOnce({ favorites: ['u9', 'u10'] })
    mockAddFavorite.mockResolvedValue({})
    const { loaders, favorites } = draw()

    await act(async () => { await loaders.loadFavorites() })
    expect(mockAddFavorite).toHaveBeenCalledWith('u9', 'test-token')
    expect(mockAddFavorite).toHaveBeenCalledWith('u10', 'test-token')
    expect(favorites.get()).toEqual(new Set(['u9', 'u10']))
  })

  it('loadFavorites с непустым серверным списком миграцию не запускает', async () => {
    localStorage.setItem('favorites', JSON.stringify(['u9']))
    mockGetFavorites.mockResolvedValueOnce({ favorites: ['u2'] })
    const { loaders, favorites } = draw()

    await act(async () => { await loaders.loadFavorites() })
    expect(mockAddFavorite).not.toHaveBeenCalled()
    expect([...favorites.get()]).toEqual(['u2'])
  })
})

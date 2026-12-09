// @vitest-environment jsdom
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Socket } from 'socket.io-client'
import {
  registerDmHandlers,
  registerDiscussionHandlers,
  registerFriendHandlers,
  registerGroupDmHandlers,
  registerNoticeHandlers,
  registerPresenceHandlers,
  registerServerHandlers,
  type AppSocketDeps,
} from './socketHandlers'
import { playNotification } from '../lib/sounds'
import type {
  Announcement,
  Community,
  Conversation,
  EventReminder,
  GroupDm,
  MessageToast,
  PersonUser,
  SecurityAlert,
  VoiceStateMember,
} from './AppData'

vi.mock('../lib/crypto/e2ee', () => ({
  decryptDmContent: vi.fn(async (_peerId: string, content: string) => content),
  getStatus: vi.fn(async () => 'active'),
  isEncrypted: vi.fn(() => false),
}))
vi.mock('../lib/net/api', () => ({
  api: { markRead: vi.fn(async () => {}) },
}))
vi.mock('../lib/sounds', () => ({
  playNotification: vi.fn(),
}))
vi.mock('../lib/platform/desktopNotifications', () => ({
  appIsInFocus: () => true,
  desktopNotificationsAvailable: () => false,
  showDesktopToast: vi.fn(async () => {}),
}))

afterEach(() => {
  vi.clearAllMocks()
})

type Handler = (...args: never[]) => unknown

class FakeSocket {
  handlers = new Map<string, Handler[]>()

  on = vi.fn((event: string, handler: Handler) => {
    const list = this.handlers.get(event) ?? []
    list.push(handler)
    this.handlers.set(event, list)
    return this
  })

  off = vi.fn((event: string, handler?: Handler) => {
    if (!handler) {
      this.handlers.delete(event)
    } else {
      const list = (this.handlers.get(event) ?? []).filter((h) => h !== handler)
      if (list.length > 0) this.handlers.set(event, list)
      else this.handlers.delete(event)
    }
    return this
  })

  async fire(event: string, ...args: unknown[]): Promise<void> {
    for (const handler of [...(this.handlers.get(event) ?? [])]) {
      await handler(...(args as never[]))
    }
  }

  asSocket(): Socket {
    return this as unknown as Socket
  }
}

function stateful<T>(initial: T): { set: Dispatch<SetStateAction<T>>; get: () => T } {
  let state = initial
  const set = ((updater: T | ((prev: T) => T)) => {
    state = typeof updater === 'function' ? (updater as (prev: T) => T)(state) : updater
  }) as Dispatch<SetStateAction<T>>
  return { set, get: () => state }
}

const peer: PersonUser = { id: 'u2', username: 'bob', displayName: 'Боб', avatarUrl: null }

function makeDeps() {
  const onlineUsers = stateful<PersonUser[]>([])
  const friends = stateful<PersonUser[]>([{ id: 'u2', username: 'bob' }])
  const conversations = stateful<Conversation[]>([])
  const unreadDms = stateful<Record<string, number>>({})
  const unreadSecretDms = stateful<Record<string, number>>({})
  const toasts = stateful<MessageToast[]>([])
  const groupDms = stateful<GroupDm[]>([])
  const unreadGroupDms = stateful<Record<string, number>>({})
  const unreadDiscussions = stateful<Record<string, { serverId: string; title: string; count: number }>>({})
  const servers = stateful<Community[]>([])
  const announcements = stateful<Announcement[]>([])
  const securityAlerts = stateful<SecurityAlert[]>([])
  const eventReminders = stateful<EventReminder[]>([])
  const loaders = {
    loadFriends: vi.fn(async () => {}),
    loadRequests: vi.fn(async () => {}),
    loadBlocks: vi.fn(async () => {}),
    loadConversations: vi.fn(async () => {}),
    loadGroupDms: vi.fn(async () => {}),
    loadServers: vi.fn(async () => {}),
    refetchFavorites: vi.fn(async () => {}),
  }
  const onLogout = vi.fn()
  const deps: AppSocketDeps = {
    meId: 'u1',
    token: 'test-token',
    activeDmRef: { current: null },
    activeGroupDmRef: { current: null },
    activeDiscussionRef: { current: null },
    blockedIdsRef: { current: new Set<string>() },
    nameOfRef: {
      current: (u) => u?.displayName || u?.username || 'Пользователь',
    },
    onLogoutRef: { current: onLogout },
    setOnlineUsers: onlineUsers.set,
    setLastSeenById: stateful<Record<string, string>>({}).set,
    setVoiceState: stateful<Record<string, VoiceStateMember[]>>({}).set,
    setFriends: friends.set,
    setConversations: conversations.set,
    setUnreadDms: unreadDms.set,
    setUnreadSecretDms: unreadSecretDms.set,
    setMessageToasts: toasts.set,
    setGroupDms: groupDms.set,
    setUnreadGroupDms: unreadGroupDms.set,
    loadGroupDms: loaders.loadGroupDms,
    setUnreadDiscussions: unreadDiscussions.set,
    setServers: servers.set,
    loadServers: loaders.loadServers,
    setAnnouncements: announcements.set,
    setSecurityAlerts: securityAlerts.set,
    setEventReminders: eventReminders.set,
    loadFriends: loaders.loadFriends,
    loadRequests: loaders.loadRequests,
    loadBlocks: loaders.loadBlocks,
    loadConversations: loaders.loadConversations,
    refetchFavorites: loaders.refetchFavorites,
  }
  return {
    deps,
    loaders,
    onLogout,
    onlineUsers,
    friends,
    conversations,
    unreadDms,
    toasts,
    groupDms,
    unreadGroupDms,
    unreadDiscussions,
    servers,
    announcements,
    eventReminders,
  }
}

describe('socketHandlers', () => {
  it('presence_delta добавляет онлайн и проставляет статус в друзья; отписка снимает обработчики', async () => {
    const fake = new FakeSocket()
    const ctx = makeDeps()
    const unregister = registerPresenceHandlers(fake.asSocket(), ctx.deps)

    await fake.fire('presence_delta', { added: [{ id: 'u2', username: 'bob', statusText: 'в игре' }], removed: [], updated: [] })
    expect(ctx.onlineUsers.get().map((u) => u.id)).toEqual(['u2'])
    expect(ctx.friends.get()[0].statusText).toBe('в игре')

    unregister()
    await fake.fire('presence_delta', { added: [{ id: 'u3', username: 'eve' }], removed: [], updated: [] })
    expect(ctx.onlineUsers.get().map((u) => u.id)).toEqual(['u2'])
  })

  it('dm_message поднимает диалог, копит непрочитанное и плашку; обновление и удаление переписки чистят список', async () => {
    const fake = new FakeSocket()
    const ctx = makeDeps()
    registerDmHandlers(fake.asSocket(), ctx.deps)

    await fake.fire('dm_message', {
      id: 'm1',
      content: 'Привет',
      createdAt: '2026-12-09T10:15:00.000Z',
      senderId: 'u2',
      recipientId: 'u1',
      sender: peer,
    })
    expect(ctx.conversations.get()[0]?.lastContent).toBe('Привет')
    expect(ctx.unreadDms.get()).toEqual({ u2: 1 })
    expect(ctx.toasts.get()[0]?.text).toBe('Привет')
    expect(ctx.toasts.get()[0]?.thread).toBe('main')
    expect(vi.mocked(playNotification)).toHaveBeenCalledWith(true)

    await fake.fire('dm_message_updated', {
      id: 'm1',
      content: 'Исправлено',
      createdAt: '2026-12-09T10:15:00.000Z',
      senderId: 'u2',
      recipientId: 'u1',
      sender: peer,
    })
    expect(ctx.conversations.get()[0]?.lastContent).toBe('Исправлено')

    await fake.fire('dm_conversation_deleted', { userId: 'u2', thread: null })
    expect(ctx.conversations.get()).toEqual([])
    expect(ctx.unreadDms.get()).toEqual({})
  })

  it('group_dm_message двигает группу наверх и копит непрочитанное; неизвестная группа зовёт перезагрузку', async () => {
    const fake = new FakeSocket()
    const ctx = makeDeps()
    const group: GroupDm = {
      id: 'g1',
      name: 'Группа',
      ownerId: 'u2',
      createdAt: '2026-12-09T09:00:00.000Z',
      updatedAt: '2026-12-09T09:00:00.000Z',
      members: [peer],
      unreadCount: 0,
      lastMessage: null,
    }
    ctx.groupDms.set([group])
    registerGroupDmHandlers(fake.asSocket(), ctx.deps)

    await fake.fire('group_dm_message', {
      id: 'gm1',
      groupId: 'g1',
      content: 'Всем привет',
      senderId: 'u2',
      sender: peer,
      createdAt: '2026-12-09T10:15:00.000Z',
    })
    expect(ctx.groupDms.get()[0]?.lastMessage?.id).toBe('gm1')
    expect(ctx.unreadGroupDms.get()).toEqual({ g1: 1 })

    await fake.fire('group_dm_message', {
      id: 'gm2',
      groupId: 'unknown',
      content: 'Чужая группа',
      senderId: 'u2',
      sender: peer,
      createdAt: '2026-12-09T10:16:00.000Z',
    })
    expect(ctx.loaders.loadGroupDms).toHaveBeenCalled()
  })

  it('discussion_activity копит непрочитанное, но пропускает своё, заблокированное и открытое', async () => {
    const fake = new FakeSocket()
    const ctx = makeDeps()
    ctx.deps.blockedIdsRef.current = new Set(['blocked'])
    registerDiscussionHandlers(fake.asSocket(), ctx.deps)

    await fake.fire('discussion_activity', { serverId: 's1', discussionId: 'd1', title: 'Тема', authorId: 'u2' })
    expect(ctx.unreadDiscussions.get().d1?.count).toBe(1)

    await fake.fire('discussion_activity', { serverId: 's1', discussionId: 'd1', authorId: 'u1' })
    await fake.fire('discussion_activity', { serverId: 's1', discussionId: 'd1', authorId: 'blocked' })
    ctx.deps.activeDiscussionRef.current = 'd1'
    await fake.fire('discussion_activity', { serverId: 's1', discussionId: 'd1', authorId: 'u2' })
    expect(ctx.unreadDiscussions.get().d1?.count).toBe(1)
  })

  it('уведомления: объявление в начало списка, напоминания дедуплицируются, сброс пароля разлогинивает', async () => {
    const fake = new FakeSocket()
    const ctx = makeDeps()
    registerNoticeHandlers(fake.asSocket(), ctx.deps)

    await fake.fire('announcement_new', { id: 'a1', title: 'Новость', body: 'Текст', createdAt: '2026-12-09T10:00:00.000Z', createdBy: 'admin' })
    expect(ctx.announcements.get().map((a) => a.id)).toEqual(['a1'])

    const reminder: EventReminder = { eventId: 'e1', serverId: 's1', serverName: 'Клуб', channelId: null, title: 'Встреча', startAt: '2026-12-09T12:00:00.000Z' }
    await fake.fire('event_reminder', reminder)
    await fake.fire('event_reminder', reminder)
    expect(ctx.eventReminders.get()).toHaveLength(1)

    await fake.fire('account_password_reset')
    expect(ctx.onLogout).toHaveBeenCalledTimes(1)
  })

  it('друзья: заявка перезагружает списки; сообщества: обновление, отзыв доступа и отписка', async () => {
    const fake = new FakeSocket()
    const ctx = makeDeps()
    registerFriendHandlers(fake.asSocket(), ctx.deps)
    const unregisterServers = registerServerHandlers(fake.asSocket(), ctx.deps)

    await fake.fire('friend_request')
    expect(ctx.loaders.loadFriends).toHaveBeenCalled()
    expect(ctx.loaders.loadRequests).toHaveBeenCalled()

    const community: Community = {
      id: 's1',
      name: 'Клуб',
      description: null,
      avatarUrl: null,
      bannerUrl: null,
      bannerFit: undefined,
      ownerId: 'u2',
      channels: [],
      members: [peer],
    }
    ctx.servers.set([community])
    await fake.fire('server_updated', { serverId: 's1', name: 'Новый клуб' })
    expect(ctx.servers.get()[0]?.name).toBe('Новый клуб')

    await fake.fire('server_access_revoked', { serverId: 's1' })
    expect(ctx.servers.get()).toEqual([])
    expect(ctx.loaders.loadServers).toHaveBeenCalled()

    unregisterServers()
    ctx.servers.set([community])
    await fake.fire('server_updated', { serverId: 's1', name: 'Снова клуб' })
    expect(ctx.servers.get()[0]?.name).toBe('Клуб')
  })
})

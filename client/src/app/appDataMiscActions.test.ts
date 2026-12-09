// @vitest-environment jsdom
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Socket } from 'socket.io-client'
import { useAppDataMiscActions, type AppDataMiscActionsDeps } from './appDataMiscActions'
import type { Announcement, EventReminder, MessageToast, PersonUser, SecurityAlert } from './AppData'

const mockMarkRead = vi.fn(async (_kind: string, _id: string, _token: string) => ({}))
const mockSetNickname = vi.fn(async (_userId: string, _value: string, _token: string) => ({}))
const mockMarkAnnouncementsSeen = vi.fn()
const mockMarkSecurityAlertsSeen = vi.fn()

vi.mock('../lib/net/api', () => ({
  api: {
    markRead: (...args: unknown[]) => mockMarkRead(args[0] as string, args[1] as string, args[2] as string),
    setNickname: (...args: unknown[]) =>
      mockSetNickname(args[0] as string, args[1] as string, args[2] as string),
    markAnnouncementsSeen: (...args: unknown[]) => mockMarkAnnouncementsSeen(...args),
    markSecurityAlertsSeen: (...args: unknown[]) => mockMarkSecurityAlertsSeen(...args),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockMarkRead.mockResolvedValue({})
  mockSetNickname.mockResolvedValue({})
  mockMarkAnnouncementsSeen.mockResolvedValue({ seenAt: '2026-12-09T12:00:00.000Z' })
  mockMarkSecurityAlertsSeen.mockResolvedValue({ seenAt: '2026-12-09T12:00:00.000Z' })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function stateful<T>(initial: T): { set: Dispatch<SetStateAction<T>>; get: () => T } {
  let state = initial
  const set = ((updater: T | ((prev: T) => T)) => {
    state = typeof updater === 'function' ? (updater as (prev: T) => T)(state) : updater
  }) as Dispatch<SetStateAction<T>>
  return { set, get: () => state }
}

type UnreadDiscussions = Record<string, { serverId: string; title: string; count: number }>

function draw(overrides: {
  socketConnected?: boolean
  announcements?: Announcement[]
  securityAlerts?: SecurityAlert[]
  seenAnnouncementsAt?: number
  seenSecurityAlertsAt?: number
} = {}) {
  const emit = vi.fn((_event: string, _payload: unknown, callback: (error: Error | null, result?: unknown) => void) => {
    callback(null, { ok: true })
  })
  const socket = {
    connected: overrides.socketConnected ?? true,
    timeout: vi.fn(() => ({ emit })),
  } as unknown as Socket
  const unreadDiscussions = stateful<UnreadDiscussions>({
    d1: { serverId: 's1', title: 'Тема', count: 2 },
    d2: { serverId: 's1', title: 'Вторая', count: 1 },
  })
  const nicknames = stateful<Record<string, string>>({})
  const onlineUsers = stateful<PersonUser[]>([
    { id: 'u1', username: 'me' },
    { id: 'u2', username: 'bob' },
  ])
  const seenAnnouncementsAt = stateful(overrides.seenAnnouncementsAt ?? 0)
  const seenSecurityAlertsAt = stateful(overrides.seenSecurityAlertsAt ?? 0)
  const eventReminders = stateful<EventReminder[]>([
    { eventId: 'e1', serverId: 's1', serverName: 'Клуб', channelId: null, title: 'Встреча', startAt: '2026-12-09T12:00:00.000Z' },
    { eventId: 'e2', serverId: 's1', serverName: 'Клуб', channelId: null, title: 'Созвон', startAt: '2026-12-09T13:00:00.000Z' },
  ])
  const toasts = stateful<MessageToast[]>([
    { id: 't1', user: { id: 'u2', username: 'bob' }, text: 'Привет', attachment: '', at: '2026-12-09T10:00:00.000Z', thread: 'main' },
    { id: 't2', user: { id: 'u3', username: 'eve' }, text: 'Снова привет', attachment: '', at: '2026-12-09T10:01:00.000Z', thread: 'main' },
  ])
  const activeDiscussionRef = { current: null as string | null }
  const deps: AppDataMiscActionsDeps = {
    socket,
    token: 'test-token',
    meId: 'u1',
    setUnreadDiscussions: unreadDiscussions.set,
    activeDiscussionRef,
    setNicknames: nicknames.set,
    setOnlineUsers: onlineUsers.set,
    announcements: overrides.announcements ?? [],
    seenAnnouncementsAt: seenAnnouncementsAt.get(),
    setSeenAnnouncementsAt: seenAnnouncementsAt.set,
    securityAlerts: overrides.securityAlerts ?? [],
    seenSecurityAlertsAt: seenSecurityAlertsAt.get(),
    setSeenSecurityAlertsAt: seenSecurityAlertsAt.set,
    setEventReminders: eventReminders.set,
    setMessageToasts: toasts.set,
  }
  const view = renderHook(() => useAppDataMiscActions(deps))
  return {
    actions: view.result.current,
    emit,
    unreadDiscussions,
    nicknames,
    onlineUsers,
    seenAnnouncementsAt,
    seenSecurityAlertsAt,
    eventReminders,
    toasts,
    activeDiscussionRef,
  }
}

describe('useAppDataMiscActions', () => {
  it('markDiscussionRead зовёт сервер и гасит только названное обсуждение; setActiveDiscussion пишет ref', () => {
    const { actions, unreadDiscussions, activeDiscussionRef } = draw()

    act(() => { actions.markDiscussionRead('d1') })
    expect(mockMarkRead).toHaveBeenCalledWith('discussion', 'd1', 'test-token')
    expect(Object.keys(unreadDiscussions.get())).toEqual(['d2'])

    act(() => { actions.setActiveDiscussion('d2') })
    expect(activeDiscussionRef.current).toBe('d2')
  })

  it('setFriendNickname хранит ник сразу, а на сервер уходит обрезанный и только последний после паузы', () => {
    vi.useFakeTimers()
    const { actions, nicknames } = draw()

    act(() => { actions.setFriendNickname('u2', 'Боб') })
    expect(nicknames.get()).toEqual({ u2: 'Боб' })
    expect(mockSetNickname).not.toHaveBeenCalled()

    act(() => { actions.setFriendNickname('u2', ' Роберт ') })
    act(() => { vi.advanceTimersByTime(500) })
    expect(mockSetNickname).toHaveBeenCalledTimes(1)
    expect(mockSetNickname).toHaveBeenCalledWith('u2', 'Роберт', 'test-token')

    act(() => { actions.setFriendNickname('u2', '   ') })
    expect(nicknames.get()).toEqual({})
    act(() => { vi.advanceTimersByTime(500) })
    expect(mockSetNickname).toHaveBeenLastCalledWith('u2', '', 'test-token')
  })

  it('setStatus обрезает текст и проставляет его себе в online; офлайн и отказ сервера — ошибки', async () => {
    const { actions, onlineUsers, emit } = draw()

    await actions.setStatus('  в игре  ')
    expect(emit).toHaveBeenCalledWith('set_status', { text: 'в игре' }, expect.any(Function))
    expect(onlineUsers.get().find((u) => u.id === 'u1')?.statusText).toBe('в игре')
    expect(onlineUsers.get().find((u) => u.id === 'u2')?.statusText).toBeUndefined()

    emit.mockImplementationOnce((_event: string, _payload: unknown, callback: (error: Error | null, result?: unknown) => void) => {
      callback(null, { ok: false, error: 'Статус запрещён' })
    })
    await expect(actions.setStatus('текст')).rejects.toThrow('Статус запрещён')

    const offline = draw({ socketConnected: false })
    await expect(offline.actions.setStatus('текст')).rejects.toThrow('Нет соединения с сервером')
  })

  it('unseen-счётчики считают только записи после курсора; markSeen при нуле на сервер не ходит', async () => {
    const cursor = new Date('2026-12-09T10:30:00.000Z').getTime()
    const announcements: Announcement[] = [
      { id: 'a1', title: 'Старая', body: '', createdAt: '2026-12-09T10:00:00.000Z', createdBy: 'admin' },
      { id: 'a2', title: 'Новая', body: '', createdAt: '2026-12-09T11:00:00.000Z', createdBy: 'admin' },
    ]
    const { actions, seenAnnouncementsAt } = draw({ announcements, seenAnnouncementsAt: cursor })
    expect(actions.unseenAnnouncementCount).toBe(1)

    await actions.markAnnouncementsSeen()
    expect(mockMarkAnnouncementsSeen).toHaveBeenCalledWith('test-token')
    expect(seenAnnouncementsAt.get()).toBe(new Date('2026-12-09T12:00:00.000Z').getTime())

    const empty = draw({ announcements: [], seenAnnouncementsAt: cursor })
    expect(empty.actions.unseenAnnouncementCount).toBe(0)
    await empty.actions.markAnnouncementsSeen()
    expect(mockMarkAnnouncementsSeen).toHaveBeenCalledTimes(1)
  })

  it('markAnnouncementsSeen при ошибке сети оставляет курсор как был', async () => {
    mockMarkAnnouncementsSeen.mockRejectedValueOnce(new Error('сеть упала'))
    const announcements: Announcement[] = [
      { id: 'a1', title: 'Новая', body: '', createdAt: '2026-12-09T11:00:00.000Z', createdBy: 'admin' },
    ]
    const { actions, seenAnnouncementsAt } = draw({ announcements, seenAnnouncementsAt: 1000 })

    await actions.markAnnouncementsSeen()
    expect(seenAnnouncementsAt.get()).toBe(1000)
  })

  it('dismiss убирают только названные плашку и напоминание', () => {
    const { actions, eventReminders, toasts } = draw()

    act(() => { actions.dismissEventReminder('e1') })
    expect(eventReminders.get().map((r) => r.eventId)).toEqual(['e2'])

    act(() => { actions.dismissMessageToast('t2') })
    expect(toasts.get().map((t) => t.id)).toEqual(['t1'])
  })
})

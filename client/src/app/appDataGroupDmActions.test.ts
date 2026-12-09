// @vitest-environment jsdom
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Socket } from 'socket.io-client'
import { useAppDataGroupDmActions, type AppDataGroupDmActionsDeps } from './appDataGroupDmActions'
import type { GroupDm, GroupDmMessage } from './AppData'

const mockMarkGroupDmRead = vi.fn(async (_groupId: string, _token: string) => ({}))

vi.mock('../lib/net/api', () => ({
  api: {
    markGroupDmRead: (...args: unknown[]) =>
      mockMarkGroupDmRead(args[0] as string, args[1] as string),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockMarkGroupDmRead.mockResolvedValue({})
})

afterEach(cleanup)

function stateful<T>(initial: T): { set: Dispatch<SetStateAction<T>>; get: () => T } {
  let state = initial
  const set = ((updater: T | ((prev: T) => T)) => {
    state = typeof updater === 'function' ? (updater as (prev: T) => T)(state) : updater
  }) as Dispatch<SetStateAction<T>>
  return { set, get: () => state }
}

function serverMessage(payload: { content?: string; groupId?: string }): GroupDmMessage {
  return {
    id: 'srv1',
    groupId: payload.groupId ?? 'g1',
    content: payload.content ?? '',
    senderId: 'u1',
    createdAt: '2026-12-09T10:15:00.000Z',
    sender: { id: 'u1', username: 'me' },
  }
}

function draw(socketConnected = true) {
  const emit = vi.fn(
    (
      _event: string,
      payload: { content?: string; groupId?: string },
      callback: (error: Error | null, result?: unknown) => void
    ) => {
      callback(null, { ok: true, message: serverMessage(payload) })
    }
  )
  const socketEmit = vi.fn()
  const socket = {
    connected: socketConnected,
    timeout: vi.fn(() => ({ emit })),
    emit: socketEmit,
  } as unknown as Socket
  const groupDms = stateful<GroupDm[]>([])
  const unreadGroupDms = stateful<Record<string, number>>({})
  const activeGroupDmRef = { current: null as string | null }
  const groupTypingSentRef = { current: 0 }
  const deps: AppDataGroupDmActionsDeps = {
    socket,
    token: 'test-token',
    setGroupDms: groupDms.set,
    setUnreadGroupDms: unreadGroupDms.set,
    activeGroupDmRef,
    groupTypingSentRef,
  }
  const view = renderHook(() => useAppDataGroupDmActions(deps))
  return { actions: view.result.current, emit, socketEmit, groupDms, unreadGroupDms, activeGroupDmRef, groupTypingSentRef }
}

describe('useAppDataGroupDmActions', () => {
  it('sendGroupDm отправляет обрезанный текст с clientId и возвращает delivered с delivery=sent', async () => {
    const { actions, emit } = draw()

    const delivered = await actions.sendGroupDm('g1', '  Привет группе  ', undefined, 'client-1', 'm0')

    expect(emit).toHaveBeenCalledWith(
      'group_dm_send',
      { groupId: 'g1', content: 'Привет группе', attachment: undefined, clientId: 'client-1', replyToId: 'm0' },
      expect.any(Function)
    )
    expect(delivered.id).toBe('srv1')
    expect(delivered.delivery).toBe('sent')
  })

  it('sendGroupDm без явного clientId генерирует groupdm:…', async () => {
    const { actions, emit } = draw()
    await actions.sendGroupDm('g1', 'текст')
    expect(emit).toHaveBeenCalledWith(
      'group_dm_send',
      expect.objectContaining({ clientId: expect.stringMatching(/^groupdm:/) }),
      expect.any(Function)
    )
  })

  it('отказ сервера и тайм-аут превращаются в понятные ошибки', async () => {
    const { actions, emit } = draw()

    emit.mockImplementationOnce((_event: string, _payload: unknown, callback: (error: Error | null, result?: unknown) => void) => {
      callback(null, { ok: false, error: 'Группа закрыта' })
    })
    await expect(actions.sendGroupDm('g1', 'текст')).rejects.toThrow('Группа закрыта')

    emit.mockImplementationOnce((_event: string, _payload: unknown, callback: (error: Error | null, result?: unknown) => void) => {
      callback(new Error('timeout'))
    })
    await expect(actions.sendGroupDm('g1', 'текст')).rejects.toThrow('Сервер не подтвердил отправку')
  })

  it('пустое сообщение и офлайн отклоняются до эмита', async () => {
    const { actions, emit } = draw()
    await expect(actions.sendGroupDm('g1', '   ')).rejects.toThrow('Пустое сообщение')
    await expect(actions.editGroupDm('m1', ' ')).rejects.toThrow('Пустое сообщение')
    expect(emit).not.toHaveBeenCalled()

    const offline = draw(false)
    await expect(offline.actions.sendGroupDm('g1', 'текст')).rejects.toThrow('Нет соединения с сервером')
    await expect(offline.actions.deleteGroupDm('m1')).rejects.toThrow('Нет соединения с сервером')
    expect(offline.emit).not.toHaveBeenCalled()
  })

  it('editGroupDm и deleteGroupDm зовут свои события с обрезанным текстом', async () => {
    const { actions, emit } = draw()

    await actions.editGroupDm('m1', '  отредактировано ')
    expect(emit).toHaveBeenCalledWith('group_dm_edit', { messageId: 'm1', content: 'отредактировано' }, expect.any(Function))

    await actions.deleteGroupDm('m1')
    expect(emit).toHaveBeenCalledWith('group_dm_delete', { messageId: 'm1' }, expect.any(Function))
  })

  it('markGroupDmRead гасит непрочитанное и обнуляет счётчик именно этой группы', () => {
    const { actions, groupDms, unreadGroupDms } = draw()
    const g1: GroupDm = {
      id: 'g1', name: 'Первая', ownerId: 'u2',
      createdAt: '2026-12-09T09:00:00.000Z', updatedAt: '2026-12-09T09:00:00.000Z',
      members: [], unreadCount: 2, lastMessage: null,
    }
    groupDms.set([g1, { ...g1, id: 'g2', name: 'Вторая', unreadCount: 1 }])
    unreadGroupDms.set({ g1: 2, g2: 1 })

    act(() => { actions.markGroupDmRead('g1') })

    expect(mockMarkGroupDmRead).toHaveBeenCalledWith('g1', 'test-token')
    expect(unreadGroupDms.get()).toEqual({ g2: 1 })
    expect(groupDms.get().map((g) => g.unreadCount)).toEqual([0, 1])
  })

  it('setActiveGroupDm пишет ref; notifyGroupDmTyping троттлится на 2500 мс', () => {
    const { actions, activeGroupDmRef, groupTypingSentRef, socketEmit } = draw()

    act(() => { actions.setActiveGroupDm('g1') })
    expect(activeGroupDmRef.current).toBe('g1')

    act(() => { actions.notifyGroupDmTyping('g1') })
    expect(socketEmit).toHaveBeenCalledWith('group_dm_typing', { groupId: 'g1' })

    act(() => { actions.notifyGroupDmTyping('g1') })
    expect(socketEmit).toHaveBeenCalledTimes(1)

    groupTypingSentRef.current = Date.now() - 3000
    act(() => { actions.notifyGroupDmTyping('g2') })
    expect(socketEmit).toHaveBeenLastCalledWith('group_dm_typing', { groupId: 'g2' })
  })
})

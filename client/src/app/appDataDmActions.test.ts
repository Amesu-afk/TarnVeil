// @vitest-environment jsdom
import type { Dispatch, SetStateAction } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Socket } from 'socket.io-client'
import { useAppDataDmActions, type AppDataDmActionsDeps } from './appDataDmActions'
import type { Conversation, DMMessage, PersonUser } from './AppData'

const mockEncryptDmContent = vi.fn()
const mockDecryptList = vi.fn(async (_peerId: string, list: DMMessage[], _thread?: string) => list)
const mockMarkRead = vi.fn(async (_kind: string, _userId: string, _token: string) => ({}))

vi.mock('../lib/crypto/e2ee', () => ({
  encryptDmContent: (...args: unknown[]) => mockEncryptDmContent(...args),
  decryptList: (...args: unknown[]) =>
    mockDecryptList(args[0] as string, args[1] as DMMessage[], args[2] as string | undefined),
}))

vi.mock('../lib/net/api', () => ({
  api: {
    markRead: (...args: unknown[]) =>
      mockMarkRead(args[0] as string, args[1] as string, args[2] as string),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockDecryptList.mockImplementation(async (_peerId: string, list: DMMessage[]) => list)
  mockEncryptDmContent.mockResolvedValue({ ok: true, encrypted: true, content: 'CIPHER' })
  mockMarkRead.mockResolvedValue({})
})

afterEach(cleanup)

function stateful<T>(initial: T): { set: Dispatch<SetStateAction<T>>; get: () => T } {
  let state = initial
  const set = ((updater: T | ((prev: T) => T)) => {
    state = typeof updater === 'function' ? (updater as (prev: T) => T)(state) : updater
  }) as Dispatch<SetStateAction<T>>
  return { set, get: () => state }
}

const me: PersonUser = { id: 'u1', username: 'me' }
const peer: PersonUser = { id: 'u2', username: 'bob' }

function serverMessage(payload: { content?: string; thread?: string }): DMMessage {
  return {
    id: 'srv1',
    content: payload.content ?? '',
    thread: payload.thread === 'secret' ? 'secret' : 'main',
    createdAt: '2026-12-09T10:15:00.000Z',
    senderId: 'u1',
    recipientId: 'u2',
    sender: me,
    recipient: peer,
  }
}

function draw(socketConnected = true) {
  const emit = vi.fn(
    (event: string, payload: { content?: string; thread?: string }, callback: (error: Error | null, result?: unknown) => void) => {
      void event
      callback(null, { ok: true, message: serverMessage(payload) })
    }
  )
  const socketEmit = vi.fn()
  const socket = {
    connected: socketConnected,
    timeout: vi.fn(() => ({ emit })),
    emit: socketEmit,
  } as unknown as Socket
  const conversations = stateful<Conversation[]>([])
  const unreadDms = stateful<Record<string, number>>({ u2: 3 })
  const unreadSecretDms = stateful<Record<string, number>>({ u2: 1 })
  const activeDmRef = { current: null as string | null }
  const typingSentRef = { current: 0 }
  const deps: AppDataDmActionsDeps = {
    socket,
    token: 'test-token',
    setConversations: conversations.set,
    setUnreadDms: unreadDms.set,
    setUnreadSecretDms: unreadSecretDms.set,
    activeDmRef,
    typingSentRef,
  }
  const view = renderHook(() => useAppDataDmActions(deps))
  return { actions: view.result.current, emit, socketEmit, conversations, unreadDms, unreadSecretDms, activeDmRef, typingSentRef }
}

describe('useAppDataDmActions', () => {
  it('sendDm в обычный чат уходит открытым текстом и поднимает диалог с превью', async () => {
    const { actions, emit, conversations } = draw()

    const delivered = await actions.sendDm(peer, '  Привет  ', undefined, undefined, 'client-1')

    expect(mockEncryptDmContent).not.toHaveBeenCalled()
    expect(emit).toHaveBeenCalledWith(
      'dm_send',
      expect.objectContaining({ clientId: 'client-1', recipientId: 'u2', thread: 'main', content: 'Привет' }),
      expect.any(Function)
    )
    expect(delivered.delivery).toBe('sent')
    expect(delivered.content).toBe('Привет')
    expect(conversations.get()[0]?.user.id).toBe('u2')
    expect(conversations.get()[0]?.lastContent).toBe('Привет')
    expect(conversations.get()[0]?.lastMessageId).toBe('srv1')
  })

  it('sendDm в секретный чат шифрует до отправки; без ключа — fail-closed и ничего не уходит', async () => {
    const { actions, emit } = draw()

    await actions.sendDm(peer, 'секрет', undefined, undefined, undefined, undefined, 'secret')
    expect(mockEncryptDmContent).toHaveBeenCalledWith('u2', 'секрет', 'secret')
    expect(emit).toHaveBeenCalledWith('dm_send', expect.objectContaining({ content: 'CIPHER', thread: 'secret' }), expect.any(Function))

    emit.mockClear()
    mockEncryptDmContent.mockResolvedValueOnce({ ok: false, encrypted: false })
    await expect(actions.sendDm(peer, 'ещё секрет', undefined, undefined, undefined, undefined, 'secret'))
      .rejects.toThrow('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования')
    expect(emit).not.toHaveBeenCalled()
  })

  it('sendDm с forceEncrypted в обычном чате различает недоступный ключ собеседника и отсутствие своего', async () => {
    const { actions } = draw()

    mockEncryptDmContent.mockResolvedValueOnce({ ok: true, encrypted: false, reason: 'peer-key-unavailable' })
    await expect(actions.sendDm(peer, 'текст', undefined, undefined, undefined, undefined, 'main', true))
      .rejects.toThrow('Ключ собеседника сейчас недоступен. Сообщение не отправлено, чтобы оно не ушло открытым текстом.')

    mockEncryptDmContent.mockResolvedValueOnce({ ok: false, encrypted: false })
    await expect(actions.sendDm(peer, 'текст', undefined, undefined, undefined, undefined, 'main', true))
      .rejects.toThrow('Ключ шифрования на этом устройстве недоступен. Сообщение не отправлено, чтобы оно не ушло открытым текстом.')
  })

  it('sendDm отклоняет пустое сообщение и отсутствие соединения до шифрования и эмита', async () => {
    const { actions, emit } = draw()
    await expect(actions.sendDm(peer, '   ')).rejects.toThrow('Пустое сообщение')
    expect(emit).not.toHaveBeenCalled()
    expect(mockEncryptDmContent).not.toHaveBeenCalled()

    const offline = draw(false)
    await expect(offline.actions.sendDm(peer, 'привет')).rejects.toThrow('Нет соединения с сервером')
    expect(offline.emit).not.toHaveBeenCalled()
  })

  it('editDm в секретном потоке шифрует правку; без ключа не отправляет', async () => {
    const { actions, emit } = draw()

    await actions.editDm(peer, 'm1', ' новая редакция ', 'secret')
    expect(mockEncryptDmContent).toHaveBeenCalledWith('u2', 'новая редакция', 'secret')
    expect(emit).toHaveBeenCalledWith('dm_edit', { messageId: 'm1', content: 'CIPHER' }, expect.any(Function))

    emit.mockClear()
    mockEncryptDmContent.mockResolvedValueOnce({ ok: false, encrypted: false })
    await expect(actions.editDm(peer, 'm1', 'правкa', 'secret'))
      .rejects.toThrow('Секретный чат недоступен: у собеседника нет ключа сквозного шифрования')
    expect(emit).not.toHaveBeenCalled()
  })

  it('deleteDm расшифровывает результат в потоке самого сообщения', async () => {
    const { actions, emit } = draw()

    await actions.deleteDm(peer, 'm1')
    expect(emit).toHaveBeenCalledWith('dm_delete', { messageId: 'm1' }, expect.any(Function))
    expect(mockDecryptList).toHaveBeenCalledWith('u2', [expect.objectContaining({ id: 'srv1' })], 'main')
  })

  it('markDmRead чистит только свой поток и зовёт сервер с нужным kind', () => {
    const { actions, unreadDms, unreadSecretDms } = draw()

    act(() => { actions.markDmRead('u2') })
    expect(mockMarkRead).toHaveBeenCalledWith('dm', 'u2', 'test-token')
    expect(unreadDms.get()).toEqual({})
    expect(unreadSecretDms.get()).toEqual({ u2: 1 })

    act(() => { actions.markDmRead('u2', 'secret') })
    expect(mockMarkRead).toHaveBeenCalledWith('dm_secret', 'u2', 'test-token')
    expect(unreadSecretDms.get()).toEqual({})
  })

  it('setActiveDm пишет ref; notifyDmTyping троттлится на 2500 мс', () => {
    const { actions, activeDmRef, typingSentRef, socketEmit } = draw()

    act(() => { actions.setActiveDm('u2') })
    expect(activeDmRef.current).toBe('u2')
    act(() => { actions.setActiveDm(null) })
    expect(activeDmRef.current).toBeNull()

    act(() => { actions.notifyDmTyping('u2', 'secret') })
    expect(socketEmit).toHaveBeenCalledWith('dm_typing', { toUserId: 'u2', thread: 'secret' })

    act(() => { actions.notifyDmTyping('u2', 'secret') })
    expect(socketEmit).toHaveBeenCalledTimes(1)

    typingSentRef.current = Date.now() - 3000
    act(() => { actions.notifyDmTyping('u2') })
    expect(socketEmit).toHaveBeenLastCalledWith('dm_typing', { toUserId: 'u2', thread: 'main' })
  })
})

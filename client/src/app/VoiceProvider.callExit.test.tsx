// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { VoiceProvider, useVoiceCtx } from './VoiceProvider'
import CallBar from '../shell/CallBar'
import { playCallEnd, startRingtone } from '../lib/sounds'
import CallJoinBanner from '../components/chat/CallJoinBanner'

const socket = vi.hoisted(() => {
  // socket.io держит несколько подписчиков на одно событие, и последний не
  // затирает предыдущих: так и в моке — иначе тест не увидит ни одного из
  // обработчиков, кроме подключённого последним.
  const handlers = new Map<string, Set<(...args: never[]) => void>>()
  const result = {
    connected: true,
    handlers,
    on: vi.fn((event: string, handler: (...args: never[]) => void) => {
      const listeners = handlers.get(event) ?? new Set<(...args: never[]) => void>()
      listeners.add(handler)
      handlers.set(event, listeners)
    }),
    off: vi.fn((event: string, handler?: (...args: never[]) => void) => {
      // socket.io снимает конкретный подписчик, а не все сразу.
      if (handler) handlers.get(event)?.delete(handler)
      else handlers.delete(event)
    }),
    emit: vi.fn((event: string, ...args: unknown[]) => {
      if (event === 'call_accept') {
        (args[1] as (error: null, result: { ok: boolean }) => void)(null, { ok: true })
      }
    }),
    timeout: vi.fn(),
  }
  result.timeout.mockReturnValue(result)
  return result
})

const voice = vi.hoisted(() => ({
  useVoice: vi.fn(),
  setAudioContainer: vi.fn(),
  setSpatialGains: vi.fn(),
  participants: [],
}))
const peer = { id: 'bob', username: 'bob', displayName: 'Боб', avatarUrl: null }

vi.mock('./AppContext', () => ({ useAppCtx: () => ({ token: 'test-token', user: { id: 'alice', username: 'alice' } }) }))
vi.mock('./AppData', () => ({ useAppData: () => ({ socket, servers: [], friends: [], nameOf: () => 'Боб' }) }))
vi.mock('../hooks/useVoice', () => ({
  useVoice: voice.useVoice,
  DEFAULT_VOICE_TUNING: { inputMode: 'voice', vadThreshold: 12, micGain: 100, pttKey: 'Space' },
}))
vi.mock('../hooks/useSpatial', () => ({ useSpatial: () => ({}) }))
vi.mock('../lib/audio/nativeCallAudio', () => ({ setNativeCallAudioActive: vi.fn(async () => {}) }))
vi.mock('../lib/sounds', () => ({
  playCallEnd: vi.fn(),
  startRingtone: vi.fn(() => Promise.resolve(true)),
  stopRingtone: vi.fn(),
}))

function Controls() {
  const v = useVoiceCtx()
  return <>
    <span data-testid="room">{v.voiceChannelId ?? 'none'}</span>
    <span data-testid="peer">{v.callPeer?.id ?? 'none'}</span>
    <span data-testid="call-status">{v.callStatus ?? 'none'}</span>
    <span data-testid="incoming">{v.incomingCall?.room ?? 'none'}</span>
    <span data-testid="ring-blocked">{String(v.ringtoneBlocked)}</span>
    <button onClick={v.retryRingtone}>Включить звонок</button>
    <button onClick={() => v.startCall(peer)}>Позвонить</button>
    <button onClick={() => v.startGroupCall({ id: 'group', name: 'Друзья' })}>Позвонить группе</button>
    <button onClick={v.acceptCall}>Принять</button>
    <button onClick={v.hangUp}>Отбой</button>
    <button onClick={() => v.setCallExpanded(false)}>Свернуть</button>
    <CallBar />
    <CallJoinBanner peerId="bob" />
  </>
}

function receive(event: string, payload: object = {}) {
  act(() => {
    for (const handler of socket.handlers.get(event) ?? []) handler(payload as never)
  })
}

function startActiveCall() {
  fireEvent.click(screen.getByRole('button', { name: 'Позвонить' }))
  receive('call_ringing', { room: 'dmcall:test' })
  receive('call_accepted')
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  voice.useVoice.mockReturnValue(voice)
  render(<VoiceProvider><Controls /></VoiceProvider>)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  socket.handlers.clear()
})

describe('отклик при завершении звонка', () => {
  it('таймаут гудков оставляет комнату и переводит звонок в ожидание', () => {
    startActiveCall()
    receive('call_waiting', { room: 'dmcall:other', reason: 'timeout' })
    expect(screen.getByTestId('call-status').textContent).toBe('active')
    receive('call_waiting', { room: 'dmcall:test', reason: 'timeout' })
    expect(screen.getByTestId('call-status').textContent).toBe('waiting')
    expect(screen.getByTestId('room').textContent).toBe('dmcall:test')
    expect(playCallEnd).not.toHaveBeenCalled()
  })

  it('выход собеседника даёт звук, но оставляет нас в звонке; возвращение продолжает разговор', () => {
    startActiveCall()
    receive('call_participant_left', { room: 'dmcall:test', userId: 'bob', remaining: 1 })
    expect(playCallEnd).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('room').textContent).toBe('dmcall:test')
    expect(screen.getByTestId('call-status').textContent).toBe('waiting')
    receive('call_accepted', { room: 'dmcall:test' })
    expect(screen.getByTestId('call-status').textContent).toBe('active')
  })

  it('возвращает членство в звонке при переподключении сокета', () => {
    startActiveCall()
    socket.emit.mockClear()
    receive('connect')
    // ack обязателен: без него шторм reconnect-событий нечем ограничить.
    expect(socket.emit).toHaveBeenCalledWith('call_resume', { room: 'dmcall:test' }, expect.any(Function))
  })

  it('заблокированный автоплей рингтона виден в состоянии и снимается повторным кликом', async () => {
    vi.mocked(startRingtone).mockResolvedValueOnce(false)
    receive('incoming_call', { from: peer, room: 'dmcall:sound' })
    await act(async () => {})
    expect(screen.getByTestId('ring-blocked').textContent).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Включить звонок' }))
    await act(async () => {})
    expect(screen.getByTestId('ring-blocked').textContent).toBe('false')
  })

  it('ответ call_sync восстанавливает входящий, потерянный за время разрыва', () => {
    receive('connect')
    const sync = socket.emit.mock.calls.filter(([event]) => event === 'call_sync').at(-1)!
    expect(screen.getByTestId('incoming').textContent).toBe('none')
    act(() => {
      (sync[2] as (state: object) => void)({
        incoming: { room: 'dmcall:restored', fromUserId: 'bob', from: peer }
      })
    })
    expect(screen.getByTestId('incoming').textContent).toBe('dmcall:restored')
  })

  it('устаревший ответ call_sync не гасит входящий, пришедший после запроса', () => {
    receive('connect')
    const sync = socket.emit.mock.calls.filter(([event]) => event === 'call_sync').at(-1)!
    receive('incoming_call', { from: peer, room: 'dmcall:late' })
    expect(screen.getByTestId('incoming').textContent).toBe('dmcall:late')
    act(() => { (sync[2] as (state: object) => void)({ incoming: null }) })
    expect(screen.getByTestId('incoming').textContent).toBe('dmcall:late')
  })

  it('показывает доступный звонок и входит только после подтверждения сервера', () => {
    const listCall = socket.emit.mock.calls.find(([event]) => event === 'call_list')!
    act(() => {
      (listCall[2] as (error: null, calls: object[]) => void)(null, [{ room: 'dmcall:continuing', peerId: 'bob', participants: 1 }])
    })
    const button = screen.getByRole('button', { name: 'Присоединиться' })
    fireEvent.click(button)
    expect(screen.getByTestId('room').textContent).toBe('none')
    const request = socket.emit.mock.calls.find(([event]) => event === 'call_join')!
    act(() => {
      (request[2] as (error: null, result: object) => void)(null, { ok: true, room: 'dmcall:continuing', peer, waiting: false })
    })
    expect(screen.getByTestId('room').textContent).toBe('dmcall:continuing')
    expect(screen.getByTestId('call-status').textContent).toBe('active')
    expect(screen.getByRole('button', { name: 'Открыть звонок' })).toBeTruthy()
    expect(socket.emit.mock.calls.some(([event]) => event === 'call_invite')).toBe(false)
  })

  it('явный отказ присоединения не захватывает комнату', () => {
    const listCall = socket.emit.mock.calls.find(([event]) => event === 'call_list')!
    act(() => {
      (listCall[2] as (error: null, calls: object[]) => void)(null, [{ room: 'dmcall:gone', peerId: 'bob', participants: 1 }])
    })
    fireEvent.click(screen.getByRole('button', { name: 'Присоединиться' }))
    const request = socket.emit.mock.calls.find(([event]) => event === 'call_join')!
    act(() => { (request[2] as (error: null, result: object) => void)(null, { ok: false, reason: 'unavailable' }) })
    expect(screen.getByTestId('room').textContent).toBe('none')
    expect(screen.getByTestId('peer').textContent).toBe('none')
    expect(screen.getByRole('status').textContent).toBe('Не удалось присоединиться к звонку')
  })

  it('сразу отключает медиа, показывает анимацию и не повторяет звук при серверном отбое', () => {
    startActiveCall()
    // Серверный отбой приходит ещё до React-рендера локального завершения.
    socket.emit.mockImplementationOnce(() => {
      for (const handler of socket.handlers.get('call_ended') ?? []) {
        handler({ room: 'dmcall:test' } as never)
      }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))

    expect(socket.emit).toHaveBeenCalledWith('call_end', { toUserId: 'bob', room: 'dmcall:test' })
    expect(screen.getByTestId('room').textContent).toBe('none')
    expect(screen.getByTestId('peer').textContent).toBe('none')
    expect(voice.useVoice.mock.lastCall?.[0]).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Звонок завершён')
    expect(screen.getByRole('status').classList.contains('ended')).toBe(true)
    expect(playCallEnd).toHaveBeenCalledTimes(1)

    receive('call_ended')
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))
    expect(playCallEnd).toHaveBeenCalledTimes(1)
    act(() => { vi.advanceTimersByTime(1800) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('срабатывает из мини-панели звонка', () => {
    startActiveCall()
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть' }))
    fireEvent.click(screen.getByRole('button', { name: 'Завершить звонок' }))
    expect(playCallEnd).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('Звонок завершён')
  })

  it('срабатывает, когда звонок завершает собеседник, и отбрасывает чужую комнату', () => {
    startActiveCall()
    receive('call_ended', { room: 'dmcall:other' })
    expect(playCallEnd).not.toHaveBeenCalled()
    expect(screen.getByTestId('room').textContent).toBe('dmcall:test')
    receive('call_ended', { room: 'dmcall:test' })
    expect(playCallEnd).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('Звонок завершён')
  })

  it('отмена исходящего вызова тоже даёт отклик', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Позвонить' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))
    expect(socket.emit).toHaveBeenCalledWith('call_cancel', { toUserId: 'bob', room: null })
    expect(playCallEnd).toHaveBeenCalledTimes(1)
  })

  it('срабатывает при выходе из группового звонка', () => {
    fireEvent.click(screen.getByRole('button', { name: 'Позвонить группе' }))
    receive('call_ringing', { room: 'dmcall:group' })
    receive('call_accepted')
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))
    expect(socket.emit).toHaveBeenCalledWith('call_end', { room: 'dmcall:group' })
    expect(playCallEnd).toHaveBeenCalledTimes(1)
  })

  it('работает и после принятия входящего вызова', () => {
    receive('incoming_call', { from: peer, room: 'dmcall:incoming' })
    fireEvent.click(screen.getByRole('button', { name: 'Принять' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))
    expect(playCallEnd).toHaveBeenCalledTimes(1)
  })

  it.each(['call_declined', 'call_unavailable'])('сохраняет причину %s без сигнала выхода', event => {
    fireEvent.click(screen.getByRole('button', { name: 'Позвонить' }))
    receive(event)
    expect(playCallEnd).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toBe(event === 'call_declined' ? 'Звонок отклонён' : 'Пользователь не в сети')
  })

  it('новый звонок убирает плашку, а его завершение снова проигрывает сигнал', () => {
    startActiveCall()
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))
    act(() => { vi.advanceTimersByTime(1000) })
    startActiveCall()
    expect(screen.queryByRole('status')).toBeNull()
    act(() => { vi.advanceTimersByTime(800) })
    expect(screen.getByTestId('room').textContent).toBe('dmcall:test')
    fireEvent.click(screen.getByRole('button', { name: 'Отбой' }))
    expect(playCallEnd).toHaveBeenCalledTimes(2)
    act(() => { vi.advanceTimersByTime(1799) })
    expect(screen.getByRole('status')).toBeTruthy()
  })
})

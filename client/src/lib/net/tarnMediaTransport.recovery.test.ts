import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TarnMediaTransport,
  type TarnMediaSession,
  type TarnMediaTransportOptions,
} from './tarnMediaTransport'
import type { AudioProcessingOptions } from '../audio/audioTuning'

const processing: AudioProcessingOptions = {
  echoCancellation: true,
  noiseSuppression: 'browser',
  autoGainControl: true,
  ownVoiceOnly: false,
  clickSuppression: false,
}

const session: TarnMediaSession = {
  backend: 'tarnmedia',
  token: 'test-token',
  url: 'ws://example.test/media',
  protocolVersion: 1,
}

function createOptions(overrides: Partial<TarnMediaTransportOptions> = {}): TarnMediaTransportOptions {
  return {
    audioProcessing: processing,
    webAudioMix: false,
    audioContainer: null,
    getParticipantVolume: () => 1,
    onConnected: () => {},
    onDisconnected: () => {},
    onParticipants: () => {},
    onVideos: () => {},
    onSpeaking: () => {},
    onStats: () => {},
    onMicError: () => {},
    onError: () => {},
    ...overrides,
  }
}

type Internals = {
  pc: unknown
  connected: boolean
  connectReject: ((error: Error) => void) | null
  handleConnectionState(): void
  handleIceConnectionState(): void
  handleSignalMessage(raw: unknown): Promise<void>
  initializePublishSlots(): Promise<void>
}

function internals(transport: TarnMediaTransport): Internals {
  return transport as unknown as Internals
}

function fakeTransceiver(kind: 'audio' | 'video') {
  return {
    direction: 'recvonly',
    receiver: { track: { kind } },
    sender: { replaceTrack: vi.fn(async () => {}) },
  }
}

// У настоящего RTCPeerConnection есть close(); фальшивому он нужен, потому что
// transport.close() зовёт его в конце теста.
function fakePc(extra: Record<string, unknown> = {}) {
  return { close: vi.fn(), ...extra }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TarnMediaTransport: восстановление оборванного пути', () => {
  it('не завершает звонок сразу при disconnected и восстанавливается, если путь вернулся', () => {
    vi.useFakeTimers()
    const onDisconnected = vi.fn()
    const onStats = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onDisconnected, onStats }))
    const internal = internals(transport)
    internal.connected = true
    internal.pc = fakePc({ connectionState: 'disconnected' })

    internal.handleConnectionState()
    // Потеря связи не показывается мгновенно: короткий разрыв при выборке
    // ICE-пути часто оживает сам, и мигать «Связь потеряна» нечестно.
    expect(onStats).not.toHaveBeenCalledWith({ ping: null, quality: 'lost' })
    vi.advanceTimersByTime(1_500)
    expect(onStats).toHaveBeenCalledWith({ ping: null, quality: 'lost' })
    expect(onDisconnected).not.toHaveBeenCalled()

    // Путь ожил раньше окна — решение о разрыве не должно догнать звонок.
    internal.pc = fakePc({ connectionState: 'connected' })
    internal.handleConnectionState()
    expect(onStats).toHaveBeenCalledWith({ ping: null, quality: 'unknown' })
    vi.advanceTimersByTime(60_000)
    expect(onDisconnected).not.toHaveBeenCalled()
    transport.close()
    vi.clearAllTimers()
  })

  it('субсекундный disconnected не мигает «Связь потеряна»', () => {
    vi.useFakeTimers()
    const onStats = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onStats }))
    const internal = internals(transport)
    internal.connected = true
    internal.pc = fakePc({ connectionState: 'disconnected' })

    internal.handleConnectionState()
    vi.advanceTimersByTime(1_400)
    expect(onStats).not.toHaveBeenCalledWith(expect.objectContaining({ quality: 'lost' }))

    internal.pc = fakePc({ connectionState: 'connected' })
    internal.handleConnectionState()
    vi.advanceTimersByTime(60_000)
    expect(onStats).not.toHaveBeenCalledWith(expect.objectContaining({ quality: 'lost' }))
    expect(onStats).not.toHaveBeenCalledWith(expect.objectContaining({ quality: 'unknown' }))
    transport.close()
    vi.clearAllTimers()
  })

  it('завершает звонок, если путь не вернулся за окно', () => {
    vi.useFakeTimers()
    const onDisconnected = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onDisconnected }))
    const internal = internals(transport)
    internal.connected = true
    internal.pc = fakePc({ connectionState: 'failed' })

    internal.handleConnectionState()
    vi.advanceTimersByTime(7_000)
    expect(onDisconnected).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(onDisconnected).toHaveBeenCalledTimes(1)
    transport.close()
    vi.clearAllTimers()
  })

  it('ранний ICE failed не завершает connect() сразу, а ждёт окно восстановления', () => {
    vi.useFakeTimers()
    const onDisconnected = vi.fn()
    const reject = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onDisconnected }))
    const internal = internals(transport)
    internal.connected = false
    internal.connectReject = reject
    internal.pc = fakePc({ connectionState: 'failed', iceConnectionState: 'failed' })

    // Раньше здесь был мгновенный reject — клиент закрывался раньше, чем SFU
    // успевал предложить ICE-restart (3 с + отложки из-за переговорировки).
    internal.handleIceConnectionState()
    expect(reject).not.toHaveBeenCalled()
    vi.advanceTimersByTime(7_000)
    expect(reject).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(reject).toHaveBeenCalledTimes(1)
    expect(onDisconnected).not.toHaveBeenCalled()
    transport.close()
    vi.clearAllTimers()
  })

  it('отклоняет connect(), если соединение так и не установилось', () => {
    vi.useFakeTimers()
    const onDisconnected = vi.fn()
    const reject = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onDisconnected }))
    const internal = internals(transport)
    internal.connected = false
    internal.connectReject = reject
    internal.pc = fakePc({ connectionState: 'disconnected' })

    internal.handleConnectionState()
    vi.advanceTimersByTime(8_000)
    expect(reject).toHaveBeenCalledTimes(1)
    expect(onDisconnected).not.toHaveBeenCalled()
    transport.close()
    vi.clearAllTimers()
  })
})

describe('TarnMediaTransport: ошибки сигналинга не рвут звонок', () => {
  it('неизвестное событие от нового SFU остаётся предупреждением', async () => {
    const onError = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onError }))
    await expect(internals(transport).handleSignalMessage(JSON.stringify({ event: 'quality', data: {} })))
      .resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledTimes(1)
    transport.close()
  })

  it('событие error от SFU не завершает разговор', async () => {
    const onError = vi.fn()
    const onDisconnected = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onError, onDisconnected }))
    await expect(internals(transport).handleSignalMessage(JSON.stringify({ event: 'error', data: { message: 'candidate rejected' } })))
      .resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'candidate rejected' }))
    expect(onDisconnected).not.toHaveBeenCalled()
    transport.close()
  })

  it('отклонённый ICE-кандидат не прерывает звонок', async () => {
    const onError = vi.fn()
    const onDisconnected = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onError, onDisconnected }))
    const internal = internals(transport)
    internal.pc = fakePc({ addIceCandidate: vi.fn().mockRejectedValue(new Error('stale ufrag')) })

    await expect(internal.handleSignalMessage(JSON.stringify({ event: 'candidate', data: { candidate: 'x' } })))
      .resolves.toBeUndefined()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onDisconnected).not.toHaveBeenCalled()
    transport.close()
  })
})

describe('TarnMediaTransport: нехватка видеослотов не роняет звонок', () => {
  it('публикует звук, если сервер не дал слот экрана', async () => {
    const onError = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({ onError }))
    const internal = internals(transport)
    internal.pc = fakePc({ getTransceivers: () => [fakeTransceiver('audio'), fakeTransceiver('video')] })

    await expect(internal.initializePublishSlots()).resolves.toBeUndefined()
    const slots = transport as unknown as { cameraTransceiver: unknown; screenTransceiver: unknown }
    expect(slots.cameraTransceiver).not.toBeNull()
    expect(slots.screenTransceiver).toBeNull()
    expect(onError).toHaveBeenCalledTimes(1)
    transport.close()
  })

  it('отказывает без слота микрофона: звук публиковать некуда', async () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const internal = internals(transport)
    internal.pc = fakePc({ getTransceivers: () => [fakeTransceiver('video'), fakeTransceiver('video')] })

    await expect(internal.initializePublishSlots()).rejects.toThrow('слот микрофона')
    transport.close()
  })
})

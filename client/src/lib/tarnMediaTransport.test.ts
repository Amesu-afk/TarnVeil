import { describe, expect, it, vi } from 'vitest'
import {
  TarnMediaTransport,
  type TarnMediaSession,
  type TarnMediaTransportOptions,
} from './tarnMediaTransport'
import type { AudioProcessingOptions } from './audioTuning'

const processing: AudioProcessingOptions = {
  echoCancellation: true,
  noiseSuppression: 'browser',
  autoGainControl: true,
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

function fakeCapture() {
  const stop = vi.fn()
  const track = {
    enabled: true,
    readyState: 'live',
    stop,
    onended: null,
  } as unknown as MediaStreamTrack
  return {
    track,
    rawTrack: track,
    denoiser: null,
    sourceNode: null,
    gainNode: null,
    limiter: null,
    analyser: null,
    destination: null,
    noiseSuppressor: null,
    connected: false,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('TarnMediaTransport microphone restart', () => {
  it('keeps the initial PTT gate closed before the first capture', () => {
    const transport = new TarnMediaTransport(session, createOptions({
      transmitMode: 'ptt',
      vadThreshold: 0.04,
    }))
    const internal = transport as unknown as { transmitMode: string; gateOpen: boolean }

    expect(internal.transmitMode).toBe('ptt')
    expect(internal.gateOpen).toBe(false)
  })

  it('discards an older capture and installs only the latest device/filter request', async () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const internal = transport as unknown as {
      captureMicrophone: ReturnType<typeof vi.fn>
      replaceMicrophoneCapture: ReturnType<typeof vi.fn>
    }
    const first = deferred<ReturnType<typeof fakeCapture>>()
    const second = deferred<ReturnType<typeof fakeCapture>>()
    const firstCapture = fakeCapture()
    const secondCapture = fakeCapture()
    const requests: Array<{ micId?: string; audioProcessing: AudioProcessingOptions }> = []
    internal.captureMicrophone = vi.fn((request) => {
      requests.push(request)
      return requests.length === 1 ? first.promise : second.promise
    })
    internal.replaceMicrophoneCapture = vi.fn(async () => true)

    const oldRestart = transport.restartMicrophone('old-mic', processing)
    await Promise.resolve()
    const nextProcessing: AudioProcessingOptions = {
      echoCancellation: false,
      noiseSuppression: 'deep',
      autoGainControl: false,
    }
    const latestRestart = transport.restartMicrophone('new-mic', nextProcessing)

    first.resolve(firstCapture)
    await vi.waitFor(() => expect(internal.captureMicrophone).toHaveBeenCalledTimes(2))
    second.resolve(secondCapture)
    await Promise.all([oldRestart, latestRestart])

    expect(requests).toEqual([
      expect.objectContaining({ micId: 'old-mic', audioProcessing: processing }),
      expect.objectContaining({ micId: 'new-mic', audioProcessing: nextProcessing }),
    ])
    expect(internal.replaceMicrophoneCapture).toHaveBeenCalledTimes(1)
    expect(internal.replaceMicrophoneCapture).toHaveBeenCalledWith(secondCapture, expect.any(Number))
    expect((firstCapture.track.stop as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1)
  })

  it('requeues the latest policy when it changes during the initial capture', async () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const internal = transport as unknown as {
      captureMicrophone: ReturnType<typeof vi.fn>
      replaceMicrophoneCapture: ReturnType<typeof vi.fn>
    }
    const first = deferred<ReturnType<typeof fakeCapture>>()
    const second = deferred<ReturnType<typeof fakeCapture>>()
    const requests: Array<{ transmitMode: string; vadThreshold: number }> = []
    internal.captureMicrophone = vi.fn((request) => {
      requests.push(request)
      return requests.length === 1 ? first.promise : second.promise
    })
    internal.replaceMicrophoneCapture = vi.fn(async () => true)

    const initialRestart = transport.restartMicrophone(undefined, processing)
    await Promise.resolve()
    transport.setTransmitPolicy('ptt', 0.04)
    first.resolve(fakeCapture())
    await vi.waitFor(() => expect(internal.captureMicrophone).toHaveBeenCalledTimes(2))
    second.resolve(fakeCapture())
    await initialRestart
    await vi.waitFor(() => expect(internal.replaceMicrophoneCapture).toHaveBeenCalledTimes(1))

    expect(requests).toEqual([
      expect.objectContaining({ transmitMode: 'open' }),
      expect.objectContaining({ transmitMode: 'ptt', vadThreshold: 0.04 }),
    ])
  })
})

describe('TarnMediaTransport media state', () => {
  it('signals PTT transmission separately from the UI mute state', () => {
    const previousWebSocket = globalThis.WebSocket
    Object.defineProperty(globalThis, 'WebSocket', {
      configurable: true,
      value: { OPEN: 1 },
    })
    try {
      const transport = new TarnMediaTransport(session, createOptions({ transmitMode: 'ptt' }))
      const sent: string[] = []
      const internal = transport as unknown as {
        authenticated: boolean
        ws: { readyState: number; send: (message: string) => void }
        microphoneTrack: MediaStreamTrack
        sendMediaState: () => void
      }
      internal.authenticated = true
      internal.ws = { readyState: 1, send: (message) => sent.push(message) }
      internal.microphoneTrack = {
        enabled: false,
        readyState: 'live',
      } as MediaStreamTrack

      internal.sendMediaState()
      transport.setPttHeld(true)

      const closed = JSON.parse(sent[0]).data
      const open = JSON.parse(sent[1]).data
      expect(closed).toMatchObject({ micMuted: false, micTransmitting: false })
      expect(open).toMatchObject({ micMuted: false, micTransmitting: true })
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        configurable: true,
        value: previousWebSocket,
      })
    }
  })
})

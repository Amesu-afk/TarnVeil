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

type FakeTransceiver = {
  mid: string | null
  direction: string
  stopped: boolean
  stop: ReturnType<typeof vi.fn>
  sender: {
    replaceTrack: ReturnType<typeof vi.fn>
    getParameters: () => { encodings: Array<Record<string, unknown>> }
    setParameters: (params: unknown) => Promise<void>
  }
  receiver: { track: { kind: 'audio' | 'video' } }
}

function fakePublishPeer(options: { failFirstCreateOffer?: boolean; rejectSendEncodings?: boolean } = {}) {
  const transceivers: FakeTransceiver[] = []
  let local: RTCSessionDescriptionInit | null = null
  let signaling: RTCSignalingState = 'stable'
  let offerCalls = 0
  const pc = {
    close: vi.fn(),
    connectionState: 'new',
    get signalingState() {
      return signaling
    },
    addTransceiver: vi.fn((kind: 'audio' | 'video', init?: { direction?: string; sendEncodings?: unknown[] }) => {
      if (init?.sendEncodings && options.rejectSendEncodings) {
        throw new TypeError('sendEncodings is not supported')
      }
      const transceiver: FakeTransceiver = {
        mid: null,
        direction: init?.direction ?? 'sendrecv',
        stopped: false,
        stop: vi.fn(() => { transceiver.stopped = true }),
        sender: {
          replaceTrack: vi.fn(async () => {}),
          getParameters: () => ({ encodings: [{}] }),
          setParameters: vi.fn(async () => {}),
        },
        receiver: { track: { kind } },
      }
      transceivers.push(transceiver)
      return transceiver
    }),
    getTransceivers: () => transceivers,
    createOffer: vi.fn(async () => {
      offerCalls += 1
      if (options.failFirstCreateOffer && offerCalls === 1) throw new Error('sendEncodings is not supported')
      return { type: 'offer' as const, sdp: 'v=0\r\n' }
    }),
    createAnswer: vi.fn(async () => ({ type: 'answer' as const, sdp: 'v=0\r\n' })),
    setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      if (description.type === 'rollback') {
        local = null
        signaling = 'stable'
        return
      }
      local = description
      transceivers.forEach((transceiver, index) => {
        if (!transceiver.mid && !transceiver.stopped) transceiver.mid = String(index)
      })
      signaling = description.type === 'offer' ? 'have-local-offer' : 'stable'
    }),
    get localDescription() {
      return local
    },
    setRemoteDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      signaling = description.type === 'offer' ? 'have-remote-offer' : 'stable'
    }),
  }
  return { pc, transceivers }
}

type Internals = {
  pc: unknown
  ws: unknown
  authenticated: boolean
  publishMode: boolean
  publishAnswered: boolean
  handleSignalMessage(raw: unknown): Promise<void>
}

function installed(
  overrides: Partial<TarnMediaTransportOptions> = {},
  fakeOptions: { failFirstCreateOffer?: boolean; rejectSendEncodings?: boolean } = {},
) {
  const transport = new TarnMediaTransport(session, createOptions(overrides))
  const internal = transport as unknown as Internals
  const { pc, transceivers } = fakePublishPeer(fakeOptions)
  const send = vi.fn()
  vi.stubGlobal('WebSocket', { OPEN: 1 })
  internal.pc = pc
  internal.ws = { readyState: 1, send, close: vi.fn() }
  internal.authenticated = true
  return { transport, internal, pc, transceivers, send }
}

function authenticatedEvent(publish: boolean, simulcast = true, simulcastLayers?: Array<{ rid: string; bitrate: number }>) {
  return JSON.stringify({
    event: 'authenticated',
    data: { participantId: 'me', protocolVersion: 1, publish, simulcast, simulcastLayers },
  })
}

function sentEvent(send: ReturnType<typeof vi.fn>, event: string) {
  for (const [raw] of send.mock.calls as Array<[string]>) {
    const message = JSON.parse(raw) as { event: string; data: unknown }
    if (message.event === event) return message.data as Record<string, unknown>
  }
  return null
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TarnMediaTransport publish-offer handshake', () => {
  it('offers its own slots with RID layers and a mid-to-source map', async () => {
    const { transport, internal, pc, send } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))

      expect(pc.addTransceiver).toHaveBeenCalledTimes(4)
      const videoCalls = pc.addTransceiver.mock.calls.filter(([kind]) => kind === 'video')
      expect(videoCalls).toHaveLength(2)
      const cameraInit = videoCalls[0][1] as { sendEncodings?: Array<{ rid?: string }> }
      expect(cameraInit.sendEncodings?.map((encoding) => encoding.rid)).toEqual(['q', 'h', 'f'])
      const screenInit = videoCalls[1][1] as { sendEncodings?: Array<{ rid?: string }> }
      expect(screenInit.sendEncodings?.map((encoding) => encoding.rid)).toEqual(['h', 'f'])

      const publishOffer = sentEvent(send, 'publish_offer')
      expect(publishOffer).not.toBeNull()
      expect(publishOffer?.sdp).toEqual({ type: 'offer', sdp: 'v=0\r\n' })
      expect(publishOffer?.midToSource).toEqual({
        0: 'microphone',
        1: 'camera',
        2: 'screen',
        3: 'screenAudio',
      })
    } finally {
      transport.close()
    }
  })

  it('uses the layer budgets advertised by the server', async () => {
    const { transport, internal, pc } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(true, true, [
        { rid: 'q', bitrate: 100_000 },
        { rid: 'h', bitrate: 300_000 },
        { rid: 'f', bitrate: 900_000 },
      ]))
      const videoCalls = pc.addTransceiver.mock.calls.filter(([kind]) => kind === 'video')
      const cameraInit = videoCalls[0][1] as { sendEncodings?: Array<{ rid?: string; maxBitrate?: number }> }
      expect(cameraInit.sendEncodings?.map((encoding) => encoding.maxBitrate)).toEqual([100_000, 300_000, 900_000])
    } finally {
      transport.close()
    }
  })

  it('keeps the publish handshake single-layer on the Android audio path', async () => {
    const { transport, internal, pc } = installed({ androidAudioPath: true })
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))
      const videoCalls = pc.addTransceiver.mock.calls.filter(([kind]) => kind === 'video')
      for (const [, init] of videoCalls) {
        expect((init as { sendEncodings?: unknown }).sendEncodings).toBeUndefined()
      }
    } finally {
      transport.close()
    }
  })

  it('does not offer publish slots to a server that predates the protocol', async () => {
    const { transport, internal, send } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(false))
      expect(internal.publishMode).toBe(false)
      expect(sentEvent(send, 'publish_offer')).toBeNull()
    } finally {
      transport.close()
    }
  })

  it('answers a server offer during publish and repeats the publish offer after it', async () => {
    vi.useFakeTimers()
    const { transport, internal, pc, transceivers, send } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))
      expect(sentEvent(send, 'publish_offer')).not.toBeNull()

      // The SFU's ICE restart wins the glare: its offer arrives while our
      // publish offer is still unanswered.
      await internal.handleSignalMessage(JSON.stringify({
        event: 'offer',
        data: { type: 'offer', sdp: 'v=0\r\n' },
      }))
      expect(pc.setLocalDescription).toHaveBeenCalledWith({ type: 'rollback' })
      expect(sentEvent(send, 'answer')).not.toBeNull()
      expect(internal.publishAnswered).toBe(false)

      // The publish offer is repeated on the now-stable transport.
      await vi.advanceTimersByTimeAsync(500)
      const offers = (send.mock.calls as Array<[string]>)
        .map(([raw]) => JSON.parse(raw) as { event: string })
        .filter((message) => message.event === 'publish_offer')
      expect(offers).toHaveLength(2)

      await internal.handleSignalMessage(JSON.stringify({
        event: 'publish_answer',
        data: { type: 'answer', sdp: 'v=0\r\n' },
      }))
      expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'v=0\r\n' })
      expect(internal.publishAnswered).toBe(true)
      expect(transceivers.every((transceiver) => transceiver.direction === 'sendrecv')).toBe(true)

      // A late retry must not create yet another offer after the answer.
      await vi.advanceTimersByTimeAsync(2000)
      const afterAnswer = (send.mock.calls as Array<[string]>)
        .map(([raw]) => JSON.parse(raw) as { event: string })
        .filter((message) => message.event === 'publish_offer')
      expect(afterAnswer).toHaveLength(2)
    } finally {
      transport.close()
    }
  })

  it('retries a publish offer the server rejected because its own offer was in flight', async () => {
    vi.useFakeTimers()
    const { transport, internal, pc, send } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))
      // Pretend the server's offer was answered elsewhere in this round, so the
      // retry can go out immediately.
      await pc.setRemoteDescription({ type: 'answer', sdp: 'v=0\r\n' })

      await internal.handleSignalMessage(JSON.stringify({
        event: 'error',
        data: { message: 'publish offer arrived while another negotiation is in flight' },
      }))
      await vi.advanceTimersByTimeAsync(500)

      const offers = (send.mock.calls as Array<[string]>)
        .map(([raw]) => JSON.parse(raw) as { event: string })
        .filter((message) => message.event === 'publish_offer')
      expect(offers).toHaveLength(2)
    } finally {
      transport.close()
    }
  })

  it('falls back to a single layer when the browser rejects sendEncodings', async () => {
    const onError = vi.fn()
    const { transport, internal, pc, transceivers, send } = installed(
      { onError },
      { failFirstCreateOffer: true },
    )
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))

      // The RID slots are stopped and replaced by four plain slots; the second
      // offer is the one that reaches the server.
      expect(pc.createOffer).toHaveBeenCalledTimes(2)
      expect(transceivers).toHaveLength(8)
      expect(transceivers.slice(0, 4).every((transceiver) => transceiver.stopped)).toBe(true)
      const publishOffer = sentEvent(send, 'publish_offer')
      expect(publishOffer?.midToSource).toEqual({
        4: 'microphone',
        5: 'camera',
        6: 'screen',
        7: 'screenAudio',
      })
      expect(onError).toHaveBeenCalled()
    } finally {
      transport.close()
    }
  })

  it('publishes one layer when addTransceiver rejects sendEncodings', async () => {
    const { transport, internal, pc, send } = installed(
      {},
      { rejectSendEncodings: true },
    )
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))
      const videoCalls = pc.addTransceiver.mock.calls.filter(([kind]) => kind === 'video')
      const accepted = videoCalls.filter(([, init]) => !(init as { sendEncodings?: unknown }).sendEncodings)
      expect(accepted).toHaveLength(2)
      for (const [, init] of accepted) {
        expect((init as { sendEncodings?: unknown }).sendEncodings).toBeUndefined()
      }
      expect(sentEvent(send, 'publish_offer')).not.toBeNull()
    } finally {
      transport.close()
    }
  })

  it('keeps answering a server that predates the publish protocol', async () => {
    const { transport, internal, pc, send } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(false))
      expect(internal.publishMode).toBe(false)
      expect(sentEvent(send, 'publish_offer')).toBeNull()

      // The old server opens the recvonly slots itself; this client only answers.
      pc.addTransceiver('audio', { direction: 'recvonly' })
      pc.addTransceiver('video', { direction: 'recvonly' })
      pc.addTransceiver('video', { direction: 'recvonly' })
      pc.addTransceiver('audio', { direction: 'recvonly' })
      await internal.handleSignalMessage(JSON.stringify({
        event: 'offer',
        data: { type: 'offer', sdp: 'v=0\r\n' },
      }))
      expect(sentEvent(send, 'answer')).not.toBeNull()
      expect(internal.publishAnswered).toBe(false)
    } finally {
      transport.close()
    }
  })
})

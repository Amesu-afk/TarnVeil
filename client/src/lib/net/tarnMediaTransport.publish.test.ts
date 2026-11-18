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
  sender: {
    replaceTrack: ReturnType<typeof vi.fn>
    getParameters: () => { encodings: Array<Record<string, unknown>> }
    setParameters: (params: unknown) => Promise<void>
  }
  receiver: { track: { kind: 'audio' | 'video' } }
}

function fakePublishPeer() {
  const transceivers: FakeTransceiver[] = []
  let local: RTCSessionDescriptionInit | null = null
  const pc = {
    close: vi.fn(),
    connectionState: 'new',
    addTransceiver: vi.fn((kind: 'audio' | 'video', init?: { direction?: string }) => {
      const transceiver: FakeTransceiver = {
        mid: null,
        direction: init?.direction ?? 'sendrecv',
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
    createOffer: vi.fn(async () => ({ type: 'offer' as const, sdp: 'v=0\r\n' })),
    setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      local = description
      transceivers.forEach((transceiver, index) => {
        if (!transceiver.mid) transceiver.mid = String(index)
      })
    }),
    get localDescription() {
      return local
    },
    setRemoteDescription: vi.fn(async () => {}),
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

function installed(overrides: Partial<TarnMediaTransportOptions> = {}) {
  const transport = new TarnMediaTransport(session, createOptions(overrides))
  const internal = transport as unknown as Internals
  const { pc, transceivers } = fakePublishPeer()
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

  it('applies publish_answer, makes the slots bidirectional and waits before accepting downstream offers', async () => {
    const { transport, internal, pc, transceivers } = installed()
    try {
      await internal.handleSignalMessage(authenticatedEvent(true))
      await expect(internal.handleSignalMessage(JSON.stringify({
        event: 'offer',
        data: { type: 'offer', sdp: 'v=0\r\n' },
      }))).rejects.toThrow('downstream-offer')

      await internal.handleSignalMessage(JSON.stringify({
        event: 'publish_answer',
        data: { type: 'answer', sdp: 'v=0\r\n' },
      }))
      expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'v=0\r\n' })
      expect(internal.publishAnswered).toBe(true)
      expect(transceivers.every((transceiver) => transceiver.direction === 'sendrecv')).toBe(true)
    } finally {
      transport.close()
    }
  })
})

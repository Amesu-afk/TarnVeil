import { describe, expect, it, vi } from 'vitest'
import {
  TarnMediaTransport,
  VOICE_BITRATE,
  preferVoiceQuality,
  type TarnMediaSession,
  type TarnMediaTransportOptions,
} from './tarnMediaTransport'
import type { AudioProcessingOptions } from '../audio/audioTuning'
import * as smartnet from '../audio/smartnet'
import * as comfortNoise from '../audio/comfortNoise'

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
    denoiserMode: 'browser' as AudioProcessingOptions['noiseSuppression'],
    denoiserDispose: null,
    denoiserOnFailure: null,
    denoiserFailureUnsubscribe: null,
    clickSuppressor: null,
    clickSuppressorActive: null as boolean | null,
    clickSuppressorBeforeDenoiser: false,
    inputNoiseHintsDispose: null,
    sourceNode: null,
    gainNode: null,
    voiceLeveler: null,
    limiter: null,
    analyser: null,
    destination: null,
    noiseSuppressor: null as boolean | null,
    ownVoiceGate: null,
    comfortNoise: null,
    connected: false,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('TarnMediaTransport: accepted Smart profile', () => {
  it.each(['smartnet', 'deep'] as const)('selects the comfort floor from the captured %s mode', mode => {
    const transport = new TarnMediaTransport(session, createOptions())
    const ctx = {} as BaseAudioContext
    const destination = {} as MediaStreamAudioDestinationNode
    const makeNode = () => ({ connect: vi.fn(), port: { postMessage: vi.fn() } })
    const capture = { ...fakeCapture(), denoiserMode: mode,
      denoiser: makeNode() as unknown as AudioWorkletNode,
      sourceNode: makeNode() as unknown as MediaStreamAudioSourceNode,
      gainNode: makeNode() as unknown as GainNode,
      analyser: { ...makeNode(), context: ctx } as unknown as AnalyserNode,
      destination }
    const factory = vi.spyOn(comfortNoise, 'createComfortNoise').mockReturnValue(null)
    try {
      const internal = transport as unknown as { connectCapturedMicrophone(value: unknown): void }
      internal.connectCapturedMicrophone(capture)
      expect(factory).toHaveBeenCalledWith(ctx, destination, mode === 'smartnet' ? 'smartnet' : 'balanced')
    } finally { vi.restoreAllMocks() }
  })

  it.each([undefined, false, true])('uses the accepted profile regardless of the retired preview preference: %s', async smartnetPreview => {
    const transport = new TarnMediaTransport(session, createOptions())
    const internal = transport as unknown as {
      getAudioContext(): AudioContext | null
      prepareDenoiser(value: AudioProcessingOptions): Promise<unknown>
    }
    const ctx = { sampleRate: 48000 } as AudioContext
    const factory = vi.spyOn(smartnet, 'createSmartNetNode').mockResolvedValue(null)
    vi.spyOn(internal, 'getAudioContext').mockReturnValue(ctx)
    try {
      const saved = { ...processing, noiseSuppression: 'smartnet' as const, smartnetPreview }
      await internal.prepareDenoiser(saved)
      expect(factory).toHaveBeenCalledWith(ctx, { quietProtection: 'protect12-bounded-v1', pauseSuppression: true })
    } finally { vi.restoreAllMocks() }
  })

  it('retains the direct mobile path even with a saved preview preference', async () => {
    const transport = new TarnMediaTransport(session, createOptions({ androidAudioPath: true }))
    const internal = transport as unknown as { prepareDenoiser(value: AudioProcessingOptions): Promise<unknown> }
    const factory = vi.spyOn(smartnet, 'createSmartNetNode').mockResolvedValue(null)
    try {
      const saved = { ...processing, noiseSuppression: 'smartnet' as const, smartnetPreview: true }
      expect(await internal.prepareDenoiser(saved))
        .toEqual({ node: null, active: null, dispose: null, onFailure: null })
      expect(factory).not.toHaveBeenCalled()
    } finally { vi.restoreAllMocks() }
  })

  it('does not restart the microphone when only VAD is unavailable', async () => {
    const transport = new TarnMediaTransport(session, createOptions({
      audioProcessing: { ...processing, noiseSuppression: 'smartnet' },
    }))
    const internal = transport as unknown as {
      setActiveMicrophoneCapture(capture: unknown): void
    }
    const restart = vi.spyOn(
      transport as unknown as { restartMicrophone(): Promise<void> },
      'restartMicrophone',
    ).mockResolvedValue(undefined)
    const capture = {
      ...fakeCapture(),
      denoiserMode: 'smartnet' as const,
      denoiserOnStats: (listener: (stats: { pauseSuppression: 'active'; vad: 'unavailable' }) => void) => {
        listener({ pauseSuppression: 'active', vad: 'unavailable' })
        return () => {}
      },
    }
    try {
      internal.setActiveMicrophoneCapture(capture)
      await new Promise<void>(resolve => queueMicrotask(resolve))
      expect(restart).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('restarts the capture once when the model-side pause gate is unavailable', async () => {
    const transport = new TarnMediaTransport(session, createOptions({
      audioProcessing: { ...processing, noiseSuppression: 'smartnet' },
    }))
    const internal = transport as unknown as {
      setActiveMicrophoneCapture(capture: unknown): void
      pauseGateRestartAttempted: boolean
    }
    const restart = vi.spyOn(
      transport as unknown as { restartMicrophone(): Promise<void> },
      'restartMicrophone',
    ).mockResolvedValue(undefined)
    let emit!: (stats: { pauseSuppression: 'unavailable' }) => void
    const capture = {
      ...fakeCapture(),
      denoiserMode: 'smartnet' as const,
      denoiserOnStats: (listener: (stats: { pauseSuppression: 'unavailable' }) => void) => {
        emit = listener
        listener({ pauseSuppression: 'unavailable' })
        return () => {}
      },
    }
    try {
      internal.setActiveMicrophoneCapture(capture)
      await new Promise<void>(resolve => queueMicrotask(resolve))
      expect(restart).toHaveBeenCalledTimes(1)
      expect(internal.pauseGateRestartAttempted).toBe(true)

      emit({ pauseSuppression: 'unavailable' })
      await Promise.resolve()
      expect(restart).toHaveBeenCalledTimes(1)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('retries a failed Smart runtime only when changing noise mode, ignoring retired preview preferences', async () => {
    const initial = { ...processing, noiseSuppression: 'smartnet' as const, smartnetPreview: true }
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: initial }))
    const internal = transport as unknown as {
      smartnetRuntimeDisabled: boolean
      captureMicrophone(): Promise<unknown>
      replaceMicrophoneCapture(): Promise<boolean>
    }
    const capture = fakeCapture()
    vi.spyOn(internal, 'captureMicrophone').mockResolvedValue(capture)
    vi.spyOn(internal, 'replaceMicrophoneCapture').mockResolvedValue(true)
    try {
      internal.smartnetRuntimeDisabled = true
      await transport.restartMicrophone(undefined, initial)
      expect(internal.smartnetRuntimeDisabled).toBe(true)
      const retiredPreference = { ...initial, smartnetPreview: false }
      await transport.restartMicrophone(undefined, retiredPreference)
      expect(internal.smartnetRuntimeDisabled).toBe(true)
      await transport.restartMicrophone(undefined, { ...initial, noiseSuppression: 'browser' })
      await transport.restartMicrophone(undefined, initial)
      expect(internal.smartnetRuntimeDisabled).toBe(false)
    } finally { vi.restoreAllMocks() }
  })
})

describe('TarnMediaTransport failed microphone capture resources', () => {
  it.each(['permission', 'missing-track', 'graph'] as const)('releases prepared SmartNet after %s failure', async (failure) => {
    const transport = new TarnMediaTransport(session, createOptions())
    const internal = transport as unknown as {
      prepareDenoiser(): Promise<unknown>
      prepareClickSuppressor(): Promise<AudioWorkletNode | null>
      getAudioContext(): AudioContext | null
      captureMicrophone(request: {
        audioProcessing: AudioProcessingOptions; micGain: number; transmitMode: 'open'; vadThreshold: number
      }): Promise<unknown>
    }
    const dispose = vi.fn(), disconnect = vi.fn(), stop = vi.fn()
    vi.spyOn(internal, 'prepareDenoiser').mockResolvedValue({ node: {}, active: true, dispose, onFailure: null })
    vi.spyOn(internal, 'prepareClickSuppressor').mockResolvedValue({ disconnect } as unknown as AudioWorkletNode)
    vi.spyOn(internal, 'getAudioContext').mockImplementation(() => { throw new Error('graph failed') })
    const track = { stop }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => {
      if (failure === 'permission') throw new DOMException('permission denied', 'NotAllowedError')
      return { getAudioTracks: () => failure === 'missing-track' ? [] : [track], getTracks: () => [track] }
    }) } })
    try {
      await expect(internal.captureMicrophone({ audioProcessing: processing, micGain: 100, transmitMode: 'open', vadThreshold: 0 })).rejects.toThrow()
      expect(dispose).toHaveBeenCalledOnce()
      expect(disconnect).toHaveBeenCalledOnce()
      expect(stop).toHaveBeenCalledTimes(failure === 'permission' ? 0 : 1)
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('preserves a shared DeepFilter worklet when a replacement microphone is denied', async () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const internal = transport as unknown as {
      prepareDenoiser(): Promise<unknown>
      prepareClickSuppressor(): Promise<AudioWorkletNode | null>
      captureMicrophone(request: {
        audioProcessing: AudioProcessingOptions; micGain: number; transmitMode: 'open'; vadThreshold: number
      }): Promise<unknown>
    }
    const disconnect = vi.fn()
    vi.spyOn(internal, 'prepareDenoiser').mockResolvedValue({ node: { disconnect }, active: true, dispose: null, onFailure: null })
    vi.spyOn(internal, 'prepareClickSuppressor').mockResolvedValue(null)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => { throw new Error('device unavailable') }) } })
    try {
      await expect(internal.captureMicrophone({ audioProcessing: { ...processing, noiseSuppression: 'deep' }, micGain: 100, transmitMode: 'open', vadThreshold: 0 })).rejects.toThrow('device unavailable')
      expect(disconnect).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
})

describe('TarnMediaTransport microphone restart', () => {
  it('does not start signaling after close cancels a pending initial microphone capture', async () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const pending = deferred<ReturnType<typeof fakeCapture>>()
    const captured = fakeCapture(), peer = vi.fn(), socket = vi.fn()
    const internal = transport as unknown as { captureMicrophone(): Promise<unknown> }
    vi.spyOn(internal, 'captureMicrophone').mockReturnValue(pending.promise)
    vi.stubGlobal('RTCPeerConnection', peer)
    vi.stubGlobal('WebSocket', socket)
    try {
      const connection = transport.connect()
      const rejected = expect(connection).rejects.toThrow('отменено')
      await Promise.resolve()
      transport.close()
      pending.resolve(captured)
      await rejected
      expect(peer).not.toHaveBeenCalled()
      expect(socket).not.toHaveBeenCalled()
      expect(captured.track.stop).toHaveBeenCalledOnce()
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

  it('releases late denoiser initialization without opening the microphone after close', async () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const pending = deferred<unknown>(), dispose = vi.fn(), gum = vi.fn()
    const internal = transport as unknown as {
      prepareDenoiser(): Promise<unknown>
      prepareClickSuppressor(): Promise<null>
      captureMicrophone(request: { audioProcessing: AudioProcessingOptions; micGain: number; transmitMode: 'open'; vadThreshold: number }): Promise<unknown>
      getAudioContext(): AudioContext | null
    }
    vi.spyOn(internal, 'prepareDenoiser').mockReturnValue(pending.promise)
    vi.spyOn(internal, 'prepareClickSuppressor').mockResolvedValue(null)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: gum } })
    try {
      const capture = internal.captureMicrophone({ audioProcessing: processing, micGain: 100, transmitMode: 'open', vadThreshold: 0 })
      const rejected = expect(capture).rejects.toThrow('отменено')
      await Promise.resolve()
      transport.close()
      pending.resolve({ node: {}, active: true, dispose, onFailure: null })
      await rejected
      expect(dispose).toHaveBeenCalledOnce()
      expect(gum).not.toHaveBeenCalled()
      expect(internal.getAudioContext()).toBeNull()
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks() }
  })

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
      ownVoiceOnly: false,
      clickSuppression: false,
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

describe('TarnMediaTransport: откат «Умного» при сбое в рантайме', () => {
  it('still disables a failed current runtime after an in-place transmit policy update', () => {
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' } }))
    const capture = { ...fakeCapture(), denoiserMode: 'smartnet' as const,
      denoiserBypass: () => true,
      rawTrack: { applyConstraints: vi.fn(async () => {}), getSettings: vi.fn(() => ({ noiseSuppression: true })) } as unknown as MediaStreamTrack }
    const internal = transport as unknown as { microphoneCapture: unknown; smartnetRuntimeDisabled: boolean; handleDenoiserRuntimeFailure(value: unknown): void }
    internal.microphoneCapture = capture
    transport.setTransmitPolicy('open', .08)
    internal.handleDenoiserRuntimeFailure(capture)
    expect(internal.smartnetRuntimeDisabled).toBe(true)
  })

  it.each(['smartnet', 'deep'] as const)('keeps a pending explicit retry when the outgoing %s capture fails', async mode => {
    const onNoiseSuppressor = vi.fn()
    const options = { ...processing, noiseSuppression: mode }
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: options, onNoiseSuppressor }))
    const oldCapture = { ...fakeCapture(), denoiserMode: mode, noiseSuppressor: true }
    const nextCapture = { ...fakeCapture(), denoiserMode: mode, noiseSuppressor: true }
    const pending = deferred<typeof nextCapture>()
    const internal = transport as unknown as {
      microphoneCapture: unknown
      captureMicrophone(): Promise<unknown>
      replaceMicrophoneCapture(): Promise<boolean>
      handleDenoiserRuntimeFailure(value: unknown): void
      smartnetRuntimeDisabled: boolean
      deepRuntimeDisabled: boolean
    }
    internal.microphoneCapture = oldCapture
    const capture = vi.spyOn(internal, 'captureMicrophone').mockReturnValue(pending.promise)
    const install = vi.spyOn(internal, 'replaceMicrophoneCapture').mockResolvedValue(true)
    try {
      const retry = transport.restartMicrophone('new-microphone', options)
      await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce())
      internal.handleDenoiserRuntimeFailure(oldCapture)
      expect(internal.smartnetRuntimeDisabled).toBe(false)
      expect(internal.deepRuntimeDisabled).toBe(false)
      pending.resolve(nextCapture)
      await retry
      expect(capture).toHaveBeenCalledOnce()
      expect(install).toHaveBeenCalledWith(nextCapture, expect.any(Number))
    } finally { vi.restoreAllMocks() }
  })

  it.each(['rejects', 'leaves noise suppression off'] as const)('does not recapture over a newer request if old fallback %s', async (outcome) => {
    const constraints = deferred<void>()
    const applyConstraints = vi.fn(async () => {
      await constraints.promise
      if (outcome === 'rejects') throw Error('device rejected old fallback')
    })
    const getSettings = vi.fn(() => ({ noiseSuppression: false }))
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' } }))
    const oldCapture = { ...fakeCapture(), denoiserMode: 'smartnet' as const,
      denoiserBypass: () => true,
      rawTrack: { applyConstraints, getSettings } as unknown as MediaStreamTrack }
    const nextCapture = fakeCapture(), pending = deferred<typeof nextCapture>()
    const internal = transport as unknown as {
      microphoneCapture: unknown
      captureMicrophone(): Promise<unknown>
      replaceMicrophoneCapture(): Promise<boolean>
      handleDenoiserRuntimeFailure(value: unknown): void
    }
    internal.microphoneCapture = oldCapture
    const capture = vi.spyOn(internal, 'captureMicrophone').mockReturnValue(pending.promise)
    const install = vi.spyOn(internal, 'replaceMicrophoneCapture').mockResolvedValue(true)
    try {
      internal.handleDenoiserRuntimeFailure(oldCapture)
      const retry = transport.restartMicrophone(undefined, { ...processing, noiseSuppression: 'deep' })
      await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce())
      constraints.resolve()
      await applyConstraints.mock.results[0].value.catch(() => {})
      await Promise.resolve()
      expect(getSettings).toHaveBeenCalledTimes(outcome === 'rejects' ? 0 : 1)
      pending.resolve(nextCapture)
      await retry
      expect(capture).toHaveBeenCalledOnce()
      expect(install).toHaveBeenCalledWith(nextCapture, expect.any(Number))
    } finally { vi.restoreAllMocks() }
  })

  it('retains the same capture and aligned Worklet fallback when browser NS is respected, without double AGC', async () => {
    const onNoiseSuppressor = vi.fn(), applyConstraints = vi.fn(async () => {})
    const getSettings = vi.fn(() => ({ noiseSuppression: true }))
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' }, onNoiseSuppressor }))
    const capture = { ...fakeCapture(), denoiserMode: 'smartnet' as const, noiseSuppressor: true,
      rawTrack: { applyConstraints, getSettings } as unknown as MediaStreamTrack, denoiserBypass: vi.fn(() => true),
      voiceLeveler: { node: {} as GainNode, update: vi.fn(), disconnect: vi.fn() },
      sourceNode: { disconnect: vi.fn() } as unknown as MediaStreamAudioSourceNode }
    const internal = transport as unknown as { microphoneCapture: unknown; restartMicrophone: ReturnType<typeof vi.fn>; handleDenoiserRuntimeFailure(value: unknown): void }
    internal.microphoneCapture = capture; internal.restartMicrophone = vi.fn(async () => {})
    internal.handleDenoiserRuntimeFailure(capture); internal.handleDenoiserRuntimeFailure(capture)
    await Promise.resolve()
    expect(applyConstraints).toHaveBeenCalledOnce()
    expect(applyConstraints).toHaveBeenCalledWith(expect.objectContaining({ echoCancellation: true, noiseSuppression: true, autoGainControl: false }))
    expect(getSettings).toHaveBeenCalledOnce()
    expect(internal.restartMicrophone).not.toHaveBeenCalled()
    expect(capture.sourceNode.disconnect).not.toHaveBeenCalled()
    expect(onNoiseSuppressor).toHaveBeenCalledOnce()
  })

  it('recaptures once when accepted constraints leave browser noise suppression off', async () => {
    const pending = deferred<void>()
    const applyConstraints = vi.fn(async () => { await pending.promise })
    const getSettings = vi.fn(() => ({ noiseSuppression: false }))
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' } }))
    const capture = { ...fakeCapture(), denoiserMode: 'smartnet' as const, noiseSuppressor: true,
      rawTrack: { applyConstraints, getSettings } as unknown as MediaStreamTrack, denoiserBypass: () => true }
    const internal = transport as unknown as { microphoneCapture: unknown; restartMicrophone: ReturnType<typeof vi.fn>; handleDenoiserRuntimeFailure(value: unknown): void }
    internal.microphoneCapture = capture; internal.restartMicrophone = vi.fn(async () => {})

    internal.handleDenoiserRuntimeFailure(capture)
    internal.handleDenoiserRuntimeFailure(capture)
    expect(internal.restartMicrophone).not.toHaveBeenCalled()
    pending.resolve()
    await applyConstraints.mock.results[0].value
    await Promise.resolve()

    expect(getSettings).toHaveBeenCalledOnce()
    expect(internal.restartMicrophone).toHaveBeenCalledOnce()
    expect(internal.restartMicrophone).toHaveBeenCalledWith(undefined, expect.objectContaining({ noiseSuppression: 'smartnet' }))
    internal.handleDenoiserRuntimeFailure(capture)
    await Promise.resolve()
    expect(internal.restartMicrophone).toHaveBeenCalledOnce()
  })

  it('uses the prepared native delay if the renderer stops, and cleans up the reserve and statistics', () => {
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' } }))
    const unsubscribe = vi.fn(), connect = vi.fn(), disconnect = vi.fn()
    const capture = { ...fakeCapture(), connected: true, denoiserMode: 'smartnet' as const, noiseSuppressor: true,
      rawTrack: { applyConstraints: vi.fn(async () => {}), getSettings: vi.fn(() => ({ noiseSuppression: true })), stop: vi.fn() } as unknown as MediaStreamTrack,
      denoiser: { disconnect } as unknown as AudioWorkletNode, denoiserBypass: () => false,
      fallbackDelay: { delayTime: { value: 0 }, disconnect: vi.fn() } as unknown as DelayNode,
      fallbackGain: { context: { currentTime: 5 }, gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, connect, disconnect: vi.fn() } as unknown as GainNode,
      denoiserOnStats: (listener: (value: { playbackDelaySamples: number }) => void) => { listener({ playbackDelaySamples: 1072 }); return unsubscribe } }
    const internal = transport as unknown as { setActiveMicrophoneCapture(value: unknown): void; handleDenoiserRuntimeFailure(value: unknown): void; disposeCapturedMicrophone(value: unknown): void }
    internal.setActiveMicrophoneCapture(capture)
    expect(capture.fallbackDelay.delayTime.value).toBeCloseTo(1072 / 48000, 8)
    internal.handleDenoiserRuntimeFailure(capture)
    expect(capture.fallbackGain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 5.003)
    expect(disconnect).toHaveBeenCalledOnce()
    internal.disposeCapturedMicrophone(capture)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(capture.fallbackDelay.disconnect).toHaveBeenCalledOnce()
    expect(capture.fallbackGain.disconnect).toHaveBeenCalledOnce()
  })

  it.each([true, false])('recaptures after rejected device constraints only if the failed capture is still current: %s', async (current) => {
    const pending = deferred<void>()
    const applyConstraints = vi.fn(async () => {
      await pending.promise
      throw new DOMException('Unsupported microphone setting', 'OverconstrainedError')
    })
    const getSettings = vi.fn(() => ({ noiseSuppression: false }))
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' } }))
    const capture = { ...fakeCapture(), denoiserMode: 'smartnet' as const, noiseSuppressor: true,
      rawTrack: { applyConstraints, getSettings } as unknown as MediaStreamTrack, denoiserBypass: () => true }
    const internal = transport as unknown as { microphoneCapture: unknown; restartMicrophone: ReturnType<typeof vi.fn>; handleDenoiserRuntimeFailure(value: unknown): void }
    internal.microphoneCapture = capture; internal.restartMicrophone = vi.fn(async () => {})
    internal.handleDenoiserRuntimeFailure(capture)
    expect(internal.restartMicrophone).not.toHaveBeenCalled()
    if (!current) internal.microphoneCapture = fakeCapture()
    pending.resolve()
    await applyConstraints.mock.results[0].value.catch(() => {})
    await Promise.resolve()
    expect(getSettings).not.toHaveBeenCalled()
    expect(internal.restartMicrophone).toHaveBeenCalledTimes(current ? 1 : 0)
  })

  it('observes AGC before manual gain and reports the actual output through float data', () => {
    const transport = new TarnMediaTransport(session, createOptions({ micGain: 50 }))
    const analyser = (value: number) => ({ fftSize: 512, getFloatTimeDomainData: (a: Float32Array) => a.fill(value) }) as unknown as AnalyserNode
    const update = vi.fn(), comfort = vi.fn(), out = analyser(.006)
    const capture = { ...fakeCapture(), preGainAnalyser: analyser(.035), comfortNoise: { update: comfort } }
    const internal = transport as unknown as { microphoneCapture: unknown; micAnalyser: AnalyserNode; micVoiceLeveler: unknown; collectLocalLevel(): void; lastLocalLevel: number }
    internal.microphoneCapture = capture; internal.micAnalyser = out; internal.micVoiceLeveler = { update }
    internal.collectLocalLevel()
    expect(internal.lastLocalLevel).toBeCloseTo(.006, 8)
    expect(update.mock.calls[0][3]).toBeCloseTo(.035, 8)
    expect(update.mock.calls[0][1]).toBe(50)
    expect(comfort.mock.calls[0][0]).toBeCloseTo(.035, 8)
  })
  it.each(['smartnet', 'deep'] as const)('один раз открывает браузерный fallback для %s и честно обновляет состояние', (mode) => {
    const onNoiseSuppressor = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({
      audioProcessing: { ...processing, noiseSuppression: mode },
      onNoiseSuppressor,
    }))
    const capture = fakeCapture()
    capture.noiseSuppressor = true
    capture.denoiserMode = mode
    const internal = transport as unknown as {
      microphoneCapture: ReturnType<typeof fakeCapture>
      smartnetRuntimeDisabled: boolean
      deepRuntimeDisabled: boolean
      restartMicrophone: ReturnType<typeof vi.fn>
      handleDenoiserRuntimeFailure: (value: ReturnType<typeof fakeCapture>) => void
    }
    internal.microphoneCapture = capture
    internal.restartMicrophone = vi.fn(async () => {})

    internal.handleDenoiserRuntimeFailure(capture)
    internal.handleDenoiserRuntimeFailure(capture)

    expect(mode === 'smartnet' ? internal.smartnetRuntimeDisabled : internal.deepRuntimeDisabled).toBe(true)
    expect(capture.noiseSuppressor).toBe(false)
    expect(onNoiseSuppressor).toHaveBeenCalledOnce()
    expect(onNoiseSuppressor).toHaveBeenCalledWith(false)
    expect(internal.restartMicrophone).toHaveBeenCalledOnce()
  })

  it('повторяет шумодав по кулдауну после сбоя, но не больше бюджета попыток', () => {
    vi.useFakeTimers()
    const transport = new TarnMediaTransport(session, createOptions({
      audioProcessing: { ...processing, noiseSuppression: 'smartnet' },
    }))
    try {
      const capture = fakeCapture()
      capture.noiseSuppressor = false
      capture.denoiserMode = 'smartnet'
      const internal = transport as unknown as {
        microphoneCapture: unknown
        smartnetRuntimeDisabled: boolean
        denoiserRecoveryAttempts: number
        scheduleDenoiserRecovery(mode: string): void
        clearDenoiserRecovery(): void
        restartMicrophone: ReturnType<typeof vi.fn>
      }
      internal.microphoneCapture = capture
      internal.smartnetRuntimeDisabled = true
      internal.restartMicrophone = vi.fn(async () => {})

      internal.scheduleDenoiserRecovery('smartnet')
      internal.scheduleDenoiserRecovery('smartnet') // дубль таймер не плодит
      vi.advanceTimersByTime(4_999)
      expect(internal.restartMicrophone).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(internal.smartnetRuntimeDisabled).toBe(false)
      expect(internal.restartMicrophone).toHaveBeenCalledOnce()
      expect(internal.denoiserRecoveryAttempts).toBe(1)

      // Успешный захват с живой моделью сбрасывает бюджет.
      internal.clearDenoiserRecovery()
      expect(internal.denoiserRecoveryAttempts).toBe(0)

      // Три попытки — и дальше проверка остаётся в честном fallback.
      for (let i = 0; i < 3; i++) {
        internal.scheduleDenoiserRecovery('smartnet')
        vi.advanceTimersByTime(5_000)
      }
      expect(internal.restartMicrophone).toHaveBeenCalledTimes(4)
      internal.scheduleDenoiserRecovery('smartnet')
      vi.advanceTimersByTime(5_000)
      expect(internal.restartMicrophone).toHaveBeenCalledTimes(4)
    } finally {
      transport.close()
      vi.useRealTimers()
    }
  })

  it('для графа микрофона берёт отдельный 48-кГц контекст, если общий не той частоты', () => {
    const transport = new TarnMediaTransport(session, createOptions())
    const shared = { sampleRate: 44100 } as AudioContext
    let constructed = 0
    class FakeGraphContext {
      sampleRate = 48_000
      constructor() { constructed++ }
      close() { return Promise.resolve() }
    }
    const internal = transport as unknown as {
      getAudioContext(): AudioContext | null
      getMicGraphContext(): AudioContext | null
    }
    vi.spyOn(internal, 'getAudioContext').mockReturnValue(shared)
    vi.stubGlobal('AudioContext', FakeGraphContext)
    try {
      const first = internal.getMicGraphContext()
      expect(first).not.toBe(shared)
      expect(first?.sampleRate).toBe(48_000)
      // Второй вызов — тот же контекст, а не новый на каждый захват.
      expect(internal.getMicGraphContext()).toBe(first)
      expect(constructed).toBe(1)
    } finally {
      transport.close()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  // In-place fallback (сохранённый source clock/track) не содержит узлов, которые
  // интегрирует модель. Если тумблер их просит — захват пересобираем, иначе
  // подавитель щелчков молча не работает до следующего перезапуска микрофона.
  it.each([
    { clickSuppression: true, ownVoiceOnly: false, expectRestart: true },
    { clickSuppression: false, ownVoiceOnly: false, expectRestart: false },
    { clickSuppression: false, ownVoiceOnly: true, expectRestart: true },
  ])('при сбое smartnet в захвате с fallbackDelay: click=$clickSuppression gate=$ownVoiceOnly → restart=$expectRestart', async ({ clickSuppression, ownVoiceOnly, expectRestart }) => {
    const transport = new TarnMediaTransport(session, createOptions({
      audioProcessing: { ...processing, noiseSuppression: 'smartnet', clickSuppression, ownVoiceOnly },
    }))
    const applyConstraints = vi.fn(async () => {})
    const getSettings = vi.fn(() => ({ noiseSuppression: true }))
    const capture = {
      ...fakeCapture(),
      denoiserMode: 'smartnet' as const,
      noiseSuppressor: true,
      rawTrack: { applyConstraints, getSettings } as unknown as MediaStreamTrack,
      denoiser: { disconnect: vi.fn() } as unknown as AudioWorkletNode,
      fallbackDelay: { disconnect: vi.fn() } as unknown as DelayNode,
      fallbackGain: {
        context: { currentTime: 0 },
        gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      } as unknown as GainNode,
    }
    const internal = transport as unknown as {
      microphoneCapture: unknown
      smartnetRuntimeDisabled: boolean
      restartMicrophone: ReturnType<typeof vi.fn>
      handleDenoiserRuntimeFailure(value: unknown): void
    }
    internal.microphoneCapture = capture
    internal.restartMicrophone = vi.fn(async () => {})

    internal.handleDenoiserRuntimeFailure(capture)
    internal.handleDenoiserRuntimeFailure(capture)

    expect(internal.smartnetRuntimeDisabled).toBe(true)
    // Браузерный NS восстанавливается на месте, без перерыва в звуке.
    expect(applyConstraints).toHaveBeenCalledOnce()
    expect(capture.denoiser.disconnect).toHaveBeenCalledOnce()
    expect(internal.restartMicrophone).toHaveBeenCalledTimes(expectRestart ? 1 : 0)
  })

  it('attributes a late failure to the active capture when another mode is already requested', () => {
    const transport = new TarnMediaTransport(session, createOptions({ audioProcessing: { ...processing, noiseSuppression: 'smartnet' } }))
    const capture = fakeCapture()
    capture.denoiserMode = 'deep'
    const internal = transport as unknown as {
      microphoneCapture: ReturnType<typeof fakeCapture>
      smartnetRuntimeDisabled: boolean
      deepRuntimeDisabled: boolean
      restartMicrophone: ReturnType<typeof vi.fn>
      handleDenoiserRuntimeFailure: (value: ReturnType<typeof fakeCapture>) => void
    }
    internal.microphoneCapture = capture
    internal.restartMicrophone = vi.fn(async () => {})
    internal.handleDenoiserRuntimeFailure(capture)
    expect(internal.deepRuntimeDisabled).toBe(true)
    expect(internal.smartnetRuntimeDisabled).toBe(false)
    expect(internal.restartMicrophone).toHaveBeenCalledWith(undefined, expect.objectContaining({ noiseSuppression: 'smartnet' }))
  })
})

describe('TarnMediaTransport packet policy', () => {
  it('keeps 20 ms on mobile and latches the saved desktop preference for the next connection', () => {
    const getItem = vi.fn(() => null as string | null)
    vi.stubGlobal('localStorage', { getItem })
    const duration = (options: Partial<TarnMediaTransportOptions> = {}) =>
      (new TarnMediaTransport(session, createOptions(options)) as unknown as { voicePacketDuration: number }).voicePacketDuration
    try {
      expect(duration()).toBe(20)
      getItem.mockReturnValue('10')
      const current = new TarnMediaTransport(session, createOptions()) as unknown as { voicePacketDuration: number }
      expect(current.voicePacketDuration).toBe(10)
      getItem.mockReturnValue('20')
      expect(current.voicePacketDuration).toBe(10)
      expect(duration()).toBe(20)
      expect(duration({ voicePacketDuration: 10 })).toBe(10)
      expect(duration({ androidAudioPath: true, voicePacketDuration: 10 })).toBe(20)
      getItem.mockReturnValue('10')
      expect(duration({ androidAudioPath: true })).toBe(20)
    } finally { vi.unstubAllGlobals() }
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

// Голос по умолчанию уходит примерно на 32 кбит/с и звучит узко независимо от того,
// насколько хорошо отработал шумодав. Правка fmtp — единственное место, где мы просим
// большего, и ломается она молча: снаружи это выглядит просто как «звук хуже, чем у других».
describe('качество голосового кодека', () => {
  const CRLF = '\r\n'
  const OFFER = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10;useinbandfec=1',
    'a=rtpmap:63 red/48000/2',
  ].join(CRLF)

  const fmtpLine = (sdp: string) => sdp.split(CRLF).find((line) => line.startsWith('a=fmtp:111'))

  it('просит битрейт и моно, не теряя прежних параметров', () => {
    const fmtp = fmtpLine(preferVoiceQuality(OFFER))
    expect(fmtp).toBeDefined()
    expect(fmtp).toContain('minptime=10')
    expect(fmtp).toContain(`maxaveragebitrate=${VOICE_BITRATE}`)
    expect(fmtp).toContain('stereo=0')
    expect(fmtp).toContain('useinbandfec=1')
    // Параметр не должен задваиваться: useinbandfec стоял и в исходном описании.
    expect(fmtp!.match(/useinbandfec=/g)).toHaveLength(1)
  })

  it('дописывает fmtp, когда его не было', () => {
    const withoutFmtp = OFFER.split(CRLF).filter((line) => !line.startsWith('a=fmtp:111')).join(CRLF)
    const result = preferVoiceQuality(withoutFmtp)
    expect(result.split(CRLF).filter((line) => line.startsWith('a=fmtp:111'))).toHaveLength(1)
    // Строки SDP разделяются именно CRLF: с одним переводом строки описание невалидно.
    expect(result).toContain(`${CRLF}a=fmtp:111 `)
  })

  it('не трогает описание без Opus', () => {
    const video = ['v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=rtpmap:96 VP8/90000'].join(CRLF)
    expect(preferVoiceQuality(video)).toBe(video)
  })

  it('повторный проход ничего не задваивает', () => {
    const once = preferVoiceQuality(OFFER)
    expect(preferVoiceQuality(once)).toBe(once)
  })
})

describe('звук демонстрации экрана', () => {
  function fakeDisplayStream(withAudio: boolean) {
    const video = { kind: 'video', stop: vi.fn(), onended: null } as unknown as MediaStreamTrack
    const audio = { kind: 'audio', stop: vi.fn(), onended: null } as unknown as MediaStreamTrack
    return {
      stream: {
        getVideoTracks: () => [video],
        getAudioTracks: () => (withAudio ? [audio] : []),
      } as unknown as MediaStream,
      video,
      audio,
    }
  }

  function fakeSender() {
    const replaceTrack = vi.fn(async () => {})
    return { sender: {
      replaceTrack,
      getParameters: vi.fn(() => ({ encodings: [{}] })),
      setParameters: vi.fn(async () => {}),
    } } as unknown as RTCRtpTransceiver
  }

  function mockDisplayMedia(impl: (constraints: MediaStreamConstraints) => Promise<MediaStream>) {
    const getDisplayMedia = vi.fn(impl)
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
    return getDisplayMedia
  }

  it('публикует звук отдельной дорожкой, а не подмешивает его в микрофон', async () => {
    const { stream, audio } = fakeDisplayStream(true)
    mockDisplayMedia(async () => stream)
    const transport = new TarnMediaTransport(session, createOptions())
    const screenSlot = fakeSender()
    const screenAudioSlot = fakeSender()
    const micSlot = fakeSender()
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: screenSlot,
      screenAudioTransceiver: screenAudioSlot,
      microphoneTransceiver: micSlot,
      sendMediaState: () => {},
      emitVideos: () => {},
    })

    await transport.setScreenEnabled(true)

    expect(screenAudioSlot.sender.replaceTrack).toHaveBeenCalledWith(audio)
    expect(micSlot.sender.replaceTrack).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  // Сервер может быть старее клиента: слота под звук тогда нет, и показ обязан
  // продолжать работать молча, а не падать.
  it('показывает экран и без слота под звук', async () => {
    const { stream, audio } = fakeDisplayStream(true)
    mockDisplayMedia(async () => stream)
    const transport = new TarnMediaTransport(session, createOptions())
    const screenSlot = fakeSender()
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: screenSlot,
      screenAudioTransceiver: null,
      sendMediaState: () => {},
      emitVideos: () => {},
    })

    await expect(transport.setScreenEnabled(true)).resolves.toBeUndefined()
    expect(screenSlot.sender.replaceTrack).toHaveBeenCalled()
    expect(audio.stop).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('повторяет запрос без звука, если браузер отказал всему запросу целиком', async () => {
    const { stream } = fakeDisplayStream(false)
    const getDisplayMedia = mockDisplayMedia(async (constraints) => {
      if (constraints.audio) throw new DOMException('unsupported', 'NotSupportedError')
      return stream
    })
    const transport = new TarnMediaTransport(session, createOptions())
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: fakeSender(),
      screenAudioTransceiver: fakeSender(),
      sendMediaState: () => {},
      emitVideos: () => {},
    })

    await transport.setScreenEnabled(true)

    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
    expect(getDisplayMedia.mock.calls[1][0]).toMatchObject({ audio: false })
    vi.unstubAllGlobals()
  })

  it('не переспрашивает, когда человек нажал «Отмена»', async () => {
    const getDisplayMedia = mockDisplayMedia(async () => {
      throw new DOMException('denied', 'NotAllowedError')
    })
    const transport = new TarnMediaTransport(session, createOptions())
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: fakeSender(),
      screenAudioTransceiver: fakeSender(),
      sendMediaState: () => {},
      emitVideos: () => {},
    })

    await expect(transport.setScreenEnabled(true)).rejects.toThrow()
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('захватывает 1440p/60 с выбранным звуком и применяет бюджет отправителя', async () => {
    const { stream } = fakeDisplayStream(false)
    const getDisplayMedia = mockDisplayMedia(async () => stream)
    const transport = new TarnMediaTransport(session, createOptions())
    const screenSlot = fakeSender()
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: screenSlot,
      sendMediaState: () => {},
      emitVideos: () => {},
    })
    await transport.setScreenEnabled(true, { resolution: 1440, frameRate: 60, audio: false })
    expect(getDisplayMedia).toHaveBeenCalledExactlyOnceWith({
      video: {
        width: { ideal: 2560, max: 2560 },
        height: { ideal: 1440, max: 1440 },
        frameRate: { ideal: 60, max: 60 },
      },
      audio: false,
    })
    expect(screenSlot.sender.setParameters).toHaveBeenCalledWith({ encodings: [{ maxBitrate: 16_000_000, maxFramerate: 60 }] })
    vi.unstubAllGlobals()
  })

  it('сохраняет выбранный профиль при повторном запросе без звука', async () => {
    const { stream } = fakeDisplayStream(false)
    const getDisplayMedia = mockDisplayMedia(async (constraints) => {
      if (constraints.audio) throw new DOMException('unsupported', 'NotSupportedError')
      return stream
    })
    const transport = new TarnMediaTransport(session, createOptions())
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: fakeSender(),
      sendMediaState: () => {},
      emitVideos: () => {},
    })
    await transport.setScreenEnabled(true, { resolution: 720, frameRate: 60, audio: true })
    expect(getDisplayMedia.mock.calls[1][0]).toMatchObject({
      video: { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 }, frameRate: { ideal: 60, max: 60 } },
      audio: false,
    })
    vi.unstubAllGlobals()
  })

  it('не публикует результат выбора экрана, если запуск уже отменён', async () => {
    const { stream, video, audio } = fakeDisplayStream(true)
    let finish!: (stream: MediaStream) => void
    mockDisplayMedia(() => new Promise<MediaStream>((resolve) => { finish = resolve }))
    const transport = new TarnMediaTransport(session, createOptions())
    const screenSlot = fakeSender()
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: screenSlot,
      sendMediaState: () => {},
      emitVideos: () => {},
    })
    const starting = transport.setScreenEnabled(true)
    await transport.setScreenEnabled(false)
    finish(stream)
    await starting
    expect(screenSlot.sender.replaceTrack).not.toHaveBeenCalledWith(video)
    expect(video.stop).toHaveBeenCalledTimes(1)
    expect(audio.stop).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('ограничивает профиль по умолчанию до 1080p/30', async () => {
    const { stream } = fakeDisplayStream(false)
    const getDisplayMedia = mockDisplayMedia(async () => stream)
    const transport = new TarnMediaTransport(session, createOptions())
    Object.assign(transport as unknown as Record<string, unknown>, {
      screenTransceiver: fakeSender(),
      sendMediaState: () => {},
      emitVideos: () => {},
    })
    await transport.setScreenEnabled(true)
    expect(getDisplayMedia.mock.calls[0][0].video).toEqual({
      width: { ideal: 1920, max: 1920 },
      height: { ideal: 1080, max: 1080 },
      frameRate: { ideal: 30, max: 30 },
    })
    vi.unstubAllGlobals()
  })

  it('освобождает экран и звук, если выбор завершился уже после выхода из звонка', async () => {
    const { stream, video, audio } = fakeDisplayStream(true)
    let finish!: (stream: MediaStream) => void
    mockDisplayMedia(() => new Promise<MediaStream>((resolve) => { finish = resolve }))
    const transport = new TarnMediaTransport(session, createOptions())
    const screenSlot = fakeSender()
    Object.assign(transport as unknown as Record<string, unknown>, { screenTransceiver: screenSlot })
    const starting = transport.setScreenEnabled(true)
    transport.close()
    finish(stream)
    await starting
    expect(screenSlot.sender.replaceTrack).not.toHaveBeenCalled()
    expect(video.stop).toHaveBeenCalledTimes(1)
    expect(audio.stop).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('после отмены не открывает повторный выбор без звука при позднем отказе браузера', async () => {
    let fail!: (error: Error) => void
    const getDisplayMedia = mockDisplayMedia(() => new Promise<MediaStream>((_resolve, reject) => { fail = reject }))
    const transport = new TarnMediaTransport(session, createOptions())
    Object.assign(transport as unknown as Record<string, unknown>, { sendMediaState: () => {}, emitVideos: () => {} })
    const starting = transport.setScreenEnabled(true)
    await transport.setScreenEnabled(false)
    fail(new DOMException('unsupported', 'NotSupportedError'))
    await expect(starting).rejects.toMatchObject({ name: 'AbortError' })
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})

describe('TarnMediaTransport output routing', () => {
  it.each(['microphone', 'screenAudio'] as const)('retains the same %s player across repeated track assignments', source => {
    const transport = new TarnMediaTransport(session, createOptions())
    const track = { kind: 'audio', id: `friend:${source}:123` } as MediaStreamTrack
    const entry = { participantId: 'friend', source, mediaTrack: track }
    const internal = transport as unknown as {
      pc: { getTransceivers(): unknown[] }
      remoteAudioTracks: Map<string, typeof entry>
      trackAssignments: Map<string, { participantId: string; source: string; trackId: string; mid: string }>
      reconcileAssignedTracks(): void
      removeRemoteAudio(mid: string): void
      addRemoteAudio(mid: string, participant: string, value: MediaStreamTrack, source: string): void
      emitVideos(): void
    }
    internal.pc = { getTransceivers: () => [{ mid: 'downlink', receiver: { track } }] }
    internal.remoteAudioTracks.set('downlink', entry)
    internal.trackAssignments.set('downlink', { mid: 'downlink', trackId: track.id, participantId: 'friend', source })
    const remove = vi.spyOn(internal, 'removeRemoteAudio')
    const add = vi.spyOn(internal, 'addRemoteAudio').mockImplementation(() => {})
    vi.spyOn(internal, 'emitVideos').mockImplementation(() => {})
    try {
      internal.reconcileAssignedTracks()
      internal.reconcileAssignedTracks()
      expect(remove).not.toHaveBeenCalled()
      expect(add).not.toHaveBeenCalled()
      expect(internal.remoteAudioTracks.get('downlink')).toBe(entry)
    } finally { vi.restoreAllMocks() }
  })

  it.each(['microphone', 'screenAudio'] as const)('does not render a self-assigned %s downlink', source => {
    const transport = new TarnMediaTransport(session, createOptions())
    const track = { kind: 'audio', id: `self:${source}:123` } as MediaStreamTrack
    const internal = transport as unknown as {
      selfParticipantId: string
      pc: { getTransceivers(): unknown[] }
      trackAssignments: Map<string, { participantId: string; source: string; trackId: string; mid: string }>
      reconcileAssignedTracks(): void
      addRemoteAudio(...args: unknown[]): void
      emitVideos(): void
    }
    internal.selfParticipantId = 'self'
    internal.pc = { getTransceivers: () => [{ mid: 'downlink', receiver: { track } }] }
    internal.trackAssignments.set('downlink', { mid: 'downlink', trackId: track.id, participantId: 'self', source })
    const add = vi.spyOn(internal, 'addRemoteAudio').mockImplementation(() => {})
    vi.spyOn(internal, 'emitVideos').mockImplementation(() => {})
    try {
      internal.reconcileAssignedTracks()
      expect(add).not.toHaveBeenCalled()
    } finally { vi.restoreAllMocks() }
  })

  it.each([
    { participantId: 'other-friend', source: 'microphone' },
    { participantId: 'friend', source: 'screenAudio' },
  ] as const)('replaces an audio route when its assignment changes to $participantId/$source', assignment => {
    const transport = new TarnMediaTransport(session, createOptions())
    const track = { kind: 'audio', id: 'downlink-track' } as MediaStreamTrack
    const entry = { participantId: 'friend', source: 'microphone', mediaTrack: track }
    const internal = transport as unknown as {
      pc: { getTransceivers(): unknown[] }
      remoteAudioTracks: Map<string, typeof entry>
      trackAssignments: Map<string, { participantId: string; source: string; trackId: string; mid: string }>
      reconcileAssignedTracks(): void
      removeRemoteAudio(mid: string): void
      addRemoteAudio(mid: string, participant: string, value: MediaStreamTrack, source: string): void
      emitVideos(): void
    }
    internal.pc = { getTransceivers: () => [{ mid: 'downlink', receiver: { track } }] }
    internal.remoteAudioTracks.set('downlink', entry)
    internal.trackAssignments.set('downlink', { mid: 'downlink', trackId: track.id, ...assignment })
    const remove = vi.spyOn(internal, 'removeRemoteAudio')
    const add = vi.spyOn(internal, 'addRemoteAudio').mockImplementation(() => {})
    vi.spyOn(internal, 'emitVideos').mockImplementation(() => {})
    try {
      internal.reconcileAssignedTracks()
      expect(remove).toHaveBeenCalledWith('downlink')
      expect(add).toHaveBeenCalledWith('downlink', assignment.participantId, track, assignment.source)
    } finally { vi.restoreAllMocks() }
  })

  function outputTransport(setSinkId?: ReturnType<typeof vi.fn>) {
    const param = () => ({ value: 0, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() })
    const context = {
      currentTime: 1,
      ...(setSinkId ? { setSinkId } : {}),
      createGain: vi.fn(() => ({ gain: param(), connect: vi.fn(), context })),
      createDynamicsCompressor: vi.fn(() => ({
        threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(), connect: vi.fn(),
      })),
      destination: {},
    }
    const volume = { value: 1.8 }
    const transport = new TarnMediaTransport(session, createOptions({
      speakerId: 'headphones-one', getParticipantVolume: () => volume.value,
    }))
    const entry = {
      participantId: 'friend', element: { muted: false, volume: 1, setSinkId: vi.fn(async () => {}) },
      analyser: { connect: vi.fn() }, gain: { gain: param(), context }, boosted: true,
      boostTarget: 1.8, boostFloor: 0,
    }
    const internal = transport as unknown as {
      audioContext: typeof context;
      participants: Map<string, { username: string }>;
      remoteAudioTracks: Map<string, typeof entry>;
      contextOutputDevice: string | null;
      clearTimers: () => void;
      startBoostGate: ReturnType<typeof vi.fn>;
    }
    internal.audioContext = context
    internal.participants.set('friend', { username: 'friend' })
    internal.remoteAudioTracks.set('one', entry)
    internal.contextOutputDevice = 'headphones-one'
    internal.startBoostGate = vi.fn()
    return { transport, internal, entry, context, volume }
  }

  it('keeps the amplified branch silent until the new headphones are selected', async () => {
    const pending = deferred<void>()
    const sink = vi.fn(() => pending.promise)
    const { transport, internal, entry } = outputTransport(sink)
    try {
      const switching = transport.switchDevices(undefined, 'headphones-two')
      await vi.waitFor(() => expect(sink).toHaveBeenCalledWith('headphones-two'))
      expect(entry.gain.gain.value).toBe(0)
      expect(entry.gain.gain.cancelScheduledValues).toHaveBeenCalled()
      expect(entry.boosted).toBe(false)
      expect(entry.element.muted).toBe(false)
      expect(entry.element.setSinkId).toHaveBeenCalledWith('headphones-two')
      pending.resolve()
      await switching
      expect(entry.boosted).toBe(true)
      expect(entry.element.muted).toBe(true)
    } finally { internal.clearTimers() }
  })

  it('routes both output paths back to the system default', async () => {
    const sink = vi.fn(async () => {})
    const { transport, internal, entry } = outputTransport(sink)
    try {
      await transport.switchDevices(undefined, '')
      expect(sink).toHaveBeenCalledWith('')
      expect(entry.element.setSinkId).toHaveBeenCalledWith('')
      expect(entry.boosted).toBe(true)
    } finally { internal.clearTimers() }
  })

  it('uses native playback when the selected output cannot be routed through Web Audio', async () => {
    const { transport, internal, entry } = outputTransport()
    try {
      await transport.switchDevices(undefined, 'headphones-two')
      expect(entry.boosted).toBe(false)
      expect(entry.gain.gain.value).toBe(0)
      expect(entry.element.muted).toBe(false)
      expect(entry.element.volume).toBe(1)
    } finally { internal.clearTimers() }
  })

  it('preserves native playback when the context rejects an output switch', async () => {
    const sink = vi.fn(async () => { throw new Error('output unavailable') })
    const { transport, internal, entry } = outputTransport(sink)
    try {
      await transport.switchDevices(undefined, 'headphones-two')
      expect(sink).toHaveBeenCalledOnce()
      expect(entry.boosted).toBe(false)
      expect(entry.gain.gain.value).toBe(0)
      expect(entry.element.muted).toBe(false)
    } finally { internal.clearTimers() }
  })

  it('serializes overlapping output changes without reactivating a stale route', async () => {
    const first = deferred<void>(), second = deferred<void>()
    const sink = vi.fn().mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    const { transport, internal, entry } = outputTransport(sink)
    try {
      const one = transport.switchDevices(undefined, 'headphones-two')
      await vi.waitFor(() => expect(sink).toHaveBeenCalledOnce())
      const two = transport.switchDevices(undefined, 'headphones-three')
      expect(sink).toHaveBeenCalledOnce()
      first.resolve(); await one
      await vi.waitFor(() => expect(sink).toHaveBeenCalledTimes(2))
      expect(sink.mock.calls.map(args => args[0])).toEqual(['headphones-two', 'headphones-three'])
      expect(entry.boosted).toBe(false)
      second.resolve(); await two
      expect(internal.contextOutputDevice).toBe('headphones-three')
      expect(entry.boosted).toBe(true)
    } finally { internal.clearTimers() }
  })
})

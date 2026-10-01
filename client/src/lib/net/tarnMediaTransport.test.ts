import { describe, expect, it, vi } from 'vitest'
import {
  TarnMediaTransport,
  VOICE_BITRATE,
  preferVoiceQuality,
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
  it('один раз открывает браузерный fallback и честно обновляет состояние', () => {
    const onNoiseSuppressor = vi.fn()
    const transport = new TarnMediaTransport(session, createOptions({
      audioProcessing: { ...processing, noiseSuppression: 'smartnet' },
      onNoiseSuppressor,
    }))
    const capture = fakeCapture()
    capture.noiseSuppressor = true
    const internal = transport as unknown as {
      microphoneCapture: ReturnType<typeof fakeCapture>
      smartnetRuntimeDisabled: boolean
      restartMicrophone: ReturnType<typeof vi.fn>
      handleDenoiserRuntimeFailure: (value: ReturnType<typeof fakeCapture>) => void
    }
    internal.microphoneCapture = capture
    internal.restartMicrophone = vi.fn(async () => {})

    internal.handleDenoiserRuntimeFailure(capture)
    internal.handleDenoiserRuntimeFailure(capture)

    expect(internal.smartnetRuntimeDisabled).toBe(true)
    expect(capture.noiseSuppressor).toBe(false)
    expect(onNoiseSuppressor).toHaveBeenCalledOnce()
    expect(onNoiseSuppressor).toHaveBeenCalledWith(false)
    expect(internal.restartMicrophone).toHaveBeenCalledOnce()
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

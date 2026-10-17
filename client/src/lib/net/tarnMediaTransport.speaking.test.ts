import { afterEach, describe, expect, it, vi } from 'vitest'
import { TarnMediaTransport, type TarnMediaTransportOptions } from './tarnMediaTransport'
import { SPEAKING_HOLD_MS } from '../audio/audioTuning'

type Participant = { username: string; micMuted: boolean }
type Entry = { participantId: string; source: string; analyser: AnalyserNode | null }
type SpeakingInternals = {
  selfParticipantId: string
  participants: Map<string, Participant>
  remoteAudioTracks: Map<string, Entry>
  micAnalyser: AnalyserNode | null
  muted: boolean
  gateOpen: boolean
  lastSpeaking: Set<string>
  collectLocalLevel(): void
  collectSpeaking(): Promise<void>
  readLocalSpeakingLevel(): Promise<number | null>
  readRemoteSpeakingLevel(entry: Entry): Promise<number | null>
}

function setup(path: 'analyser' | 'stats') {
  let now = 1000, localLevel: number | null = 0, remoteLevel: number | null = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const onSpeaking = vi.fn()
  const noop = () => {}
  const options: TarnMediaTransportOptions = {
    audioProcessing: { echoCancellation: true, noiseSuppression: 'browser', autoGainControl: true, ownVoiceOnly: false, clickSuppression: false },
    webAudioMix: path === 'analyser', androidAudioPath: path === 'stats', audioContainer: null,
    getParticipantVolume: () => 1, onConnected: noop, onDisconnected: noop,
    onParticipants: noop, onVideos: noop, onSpeaking, onStats: noop, onMicError: noop, onError: noop,
  }
  const transport = new TarnMediaTransport({ backend: 'tarnmedia', token: 'test-token', url: 'ws://example.test', protocolVersion: 1 }, options)
  const internal = transport as unknown as SpeakingInternals
  const analyser = (read: () => number | null) => ({ fftSize: 2048, getFloatTimeDomainData: (data: Float32Array) => { data.fill(read() ?? 0) } }) as unknown as AnalyserNode
  internal.selfParticipantId = 'self'
  internal.participants.set('self', { username: 'alice', micMuted: false })
  internal.participants.set('peer', { username: 'bob', micMuted: false })
  internal.micAnalyser = path === 'analyser' ? analyser(() => localLevel) : null
  internal.remoteAudioTracks.set('peer-mic', { participantId: 'peer', source: 'microphone', analyser: path === 'analyser' ? analyser(() => remoteLevel) : null })
  vi.spyOn(internal, 'readLocalSpeakingLevel').mockImplementation(async () => localLevel)
  vi.spyOn(internal, 'readRemoteSpeakingLevel').mockImplementation(async () => remoteLevel)
  async function sample(advance = 120) { now += advance; internal.collectLocalLevel(); await internal.collectSpeaking() }
  return { internal, onSpeaking, sample, levels(local: number | null, remote: number | null) { localLevel = local; remoteLevel = remote } }
}

afterEach(() => vi.restoreAllMocks())

describe.each(['analyser', 'stats'] as const)('детектор говорящего через %s', path => {
  it('распознаёт тихий голос одинаково у себя и собеседника после тишины', async () => {
    const s = setup(path)
    s.levels(0.001, 0.001)
    for (let i = 0; i < 30; i++) await s.sample()
    expect(s.internal.lastSpeaking).toEqual(new Set())
    s.levels(0.018, 0.018)
    await s.sample()
    expect(s.internal.lastSpeaking).toEqual(new Set(['alice', 'bob']))
  })

  it('включается от голоса и гаснет после паузы с выдержкой 480 мс', async () => {
    const s = setup(path)
    s.levels(0.1, 0.1)
    await s.sample()
    expect(s.internal.lastSpeaking).toEqual(new Set(['alice', 'bob']))
    s.levels(0, 0)
    await s.sample(SPEAKING_HOLD_MS - 1)
    expect(s.internal.lastSpeaking).toEqual(new Set(['alice', 'bob']))
    await s.sample(1)
    expect(s.internal.lastSpeaking).toEqual(new Set())
  })

  it.each(['mute', 'gate'] as const)('снимает собственную обводку сразу после %s', async mode => {
    const s = setup(path)
    s.levels(0.1, 0)
    await s.sample()
    expect(s.internal.lastSpeaking.has('alice')).toBe(true)
    if (mode === 'mute') s.internal.muted = true
    else s.internal.gateOpen = false
    await s.sample(1)
    expect(s.internal.lastSpeaking.has('alice')).toBe(false)
  })

  it('не считает звук демонстрации речью участника', async () => {
    const s = setup(path)
    s.internal.remoteAudioTracks.get('peer-mic')!.source = 'screenAudio'
    s.levels(0, 1)
    await s.sample()
    expect(s.internal.lastSpeaking).toEqual(new Set())
    expect(s.onSpeaking).not.toHaveBeenCalled()
  })

  it.each(['muted', 'left'] as const)('гасит собеседника, который %s', async state => {
    const s = setup(path)
    s.levels(0, 0.1)
    await s.sample()
    expect(s.internal.lastSpeaking.has('bob')).toBe(true)
    if (state === 'muted') s.internal.participants.get('peer')!.micMuted = true
    else s.internal.participants.delete('peer')
    await s.sample(1)
    expect(s.internal.lastSpeaking.has('bob')).toBe(false)
  })
})

describe('изменение участников во время асинхронного измерения', () => {
  it.each(['muted', 'left', 'track-replaced'] as const)('не возвращает обводку, если собеседник %s во время getStats', async state => {
    const s = setup('analyser')
    s.internal.micAnalyser = null
    s.levels(0, 0.1)
    let release!: (value: number) => void
    vi.mocked(s.internal.readLocalSpeakingLevel).mockReturnValue(new Promise<number>(resolve => { release = resolve }))
    const pending = s.internal.collectSpeaking()
    if (state === 'muted') s.internal.participants.get('peer')!.micMuted = true
    else if (state === 'left') s.internal.participants.delete('peer')
    else s.internal.remoteAudioTracks.set('peer-mic', { participantId: 'peer', source: 'microphone', analyser: null })
    release(0)
    await pending
    expect(s.internal.lastSpeaking.has('bob')).toBe(false)
  })
})

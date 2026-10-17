// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TarnMediaTransport, type TarnMediaVideo, type TarnMediaTransportOptions } from './tarnMediaTransport'

beforeEach(() => {
  vi.stubGlobal('MediaStream', class { constructor(public tracks: MediaStreamTrack[]) {} })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(webAudioMix: boolean) {
  const onVideos = vi.fn()
  const options: TarnMediaTransportOptions = {
    audioProcessing: { echoCancellation: true, noiseSuppression: 'browser', autoGainControl: true, ownVoiceOnly: false, clickSuppression: false },
    webAudioMix, audioContainer: null, getParticipantVolume: () => 1,
    onConnected: vi.fn(), onDisconnected: vi.fn(), onParticipants: vi.fn(), onVideos,
    onSpeaking: vi.fn(), onStats: vi.fn(), onMicError: vi.fn(), onError: vi.fn(),
  }
  const transport = new TarnMediaTransport({ backend: 'tarnmedia', token: 'test-token', url: 'ws://example.test', protocolVersion: 1 }, options)
  const param = () => ({ value: 1, cancelScheduledValues: vi.fn() })
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), fftSize: 0 })
  const context = {
    destination: {}, close: vi.fn(async () => {}),
    createMediaStreamSource: node, createAnalyser: node,
    createGain: () => ({ ...node(), gain: param(), context }),
  }
  type Entry = { element: HTMLAudioElement | null; gain: { gain: { value: number } } | null }
  const internal = transport as unknown as {
    audioContext: unknown;
    participants: Map<string, unknown>;
    remoteAudioTracks: Map<string, Entry>;
    addAssignedRemoteTrack(mid: string, track: MediaStreamTrack, assignment: { participantId: string; trackId: string; source: string }): void;
    getAudioContext(): unknown;
    ensureMediaTimers(): void;
  }
  internal.audioContext = webAudioMix ? context : null
  vi.spyOn(internal, 'getAudioContext').mockReturnValue(webAudioMix ? context : null)
  vi.spyOn(internal, 'ensureMediaTimers').mockImplementation(() => {})
  for (const id of ['alice', 'bob']) internal.participants.set(id, { username: id, screenOn: true })
  function add(id: string, source: 'screen' | 'screenAudio' | 'microphone') {
    const track = { kind: source === 'screen' ? 'video' : 'audio', onended: null } as unknown as MediaStreamTrack
    const key = id + ':' + source
    internal.addAssignedRemoteTrack(key, track, { participantId: id, trackId: key, source })
    return track
  }
  const video = (id: string) => (onVideos.mock.calls.at(-1)![0] as TarnMediaVideo[]).find((item) => item.participantId === id)!
  const volume = (key: string) => {
    const entry = internal.remoteAudioTracks.get(key)!
    return entry.element ? (entry.element.muted ? 0 : entry.element.volume) : entry.gain!.gain.value
  }
  return { transport, internal, add, video, volume }
}

describe('звук трансляции включается вместе с просмотром', () => {
  it.each([false, true])('при входе слышен только голос; просмотр, закрытие и deafen управляют звуком экрана (Web Audio: %s)', (mix) => {
    const { transport, add, video, volume } = setup(mix)
    try {
      add('alice', 'screenAudio')
      add('alice', 'microphone')
      add('alice', 'screen')
      add('bob', 'screenAudio')
      add('bob', 'screen')
      expect(volume('alice:microphone')).toBe(1)
      expect(volume('alice:screenAudio')).toBe(0)
      expect(volume('bob:screenAudio')).toBe(0)
      const main = document.createElement('video')
      const preview = document.createElement('video')
      const track = video('alice').track
      track.attach(main)
      track.attach(preview)
      expect(volume('alice:screenAudio')).toBe(1)
      expect(volume('bob:screenAudio')).toBe(0)
      transport.setDeafened(true)
      expect(volume('alice:screenAudio')).toBe(0)
      transport.setDeafened(false)
      expect(volume('alice:screenAudio')).toBe(1)
      track.detach(preview)
      expect(volume('alice:screenAudio')).toBe(1)
      track.detach(main)
      expect(volume('alice:screenAudio')).toBe(0)
      expect(volume('alice:microphone')).toBe(1)
      transport.setDeafened(true)
      transport.setDeafened(false)
      expect(volume('alice:screenAudio')).toBe(0)
    } finally { transport.close() }
  })

  it('включает позднюю аудиодорожку только для открытого экрана и гасит звук при завершении видео', () => {
    const { transport, add, video, volume } = setup(false)
    try {
      const mediaTrack = add('alice', 'screen')
      video('alice').track.attach(document.createElement('video'))
      add('alice', 'screenAudio')
      expect(volume('alice:screenAudio')).toBe(1)
      mediaTrack.onended?.(new Event('ended'))
      expect(volume('alice:screenAudio')).toBe(0)
      add('alice', 'screen')
      expect(volume('alice:screenAudio')).toBe(0)
    } finally { transport.close() }
  })
})

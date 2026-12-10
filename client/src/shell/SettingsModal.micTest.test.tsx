// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SettingsModal from './SettingsModal'

vi.mock('../app/AppContext', () => ({ useAppCtx: () => ({
  user: { id: 'mic-test', username: 'mic-test' }, token: 'local-test',
}) }))
vi.mock('../app/AppData', () => ({ useAppData: () => ({ statusOf: () => '', setStatus: vi.fn() }) }))
vi.mock('../components/AndroidUpdatePrompt', () => ({ useAndroidUpdate: () => ({}) }))
vi.mock('../components/DesktopUpdatePrompt', () => ({ useDesktopUpdate: () => ({}) }))
vi.mock('../i18n/LanguageProvider', () => ({ useLanguage: () => ({ language: 'ru' }), privacyPolicyPath: () => '/privacy' }))
vi.mock('../i18n/translation', () => ({ useTranslationSettings: () => ({}) }))
vi.mock('../lib/platform/mobileAudio', () => ({ isMobileAudioPath: () => false }))
vi.mock('../app/VoiceProvider', async () => {
  const { useState } = await import('react')
  return { useVoiceCtx: () => {
    const [audioProcessing, setAudioProcessing] = useState({
      noiseSuppression: 'browser', echoCancellation: true, autoGainControl: true,
      clickSuppression: false, ownVoiceOnly: false,
    })
    return {
      audioProcessing, setAudioProcessing, callStatus: null, incomingCall: null,
      micId: '', spkId: '', camId: '', setMicId: vi.fn(), setSpkId: vi.fn(),
      voiceTuning: { inputMode: 'voice', vadThreshold: 0, micGain: 100, pttKey: 'Space' },
      setVoiceTuning: vi.fn(), noiseSuppressor: null, clickSuppressor: null,
    }
  } }
})
vi.mock('../lib/audio/smartnet', () => ({
  smartNetOptionsForAudioProcessing: () => ({ quietProtection: 'protect12-bounded-v1' }),
  createSmartNetNode: vi.fn(async () => ({ node: makeNode(), onFailure: vi.fn(), dispose: vi.fn() })),
}))
vi.mock('../lib/audio/deepFilterNet', () => ({ createDeepFilterNode: vi.fn(async () => makeNode()) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function makeNode() {
  return {
    gain: { value: 1, setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn(),
    port: { postMessage: vi.fn() },
  }
}

let deferClose = false
const contexts: TestAudioContext[] = []
class TestAudioContext {
  sampleRate = 48000
  currentTime = 0
  state = 'running'
  destination = makeNode()
  closed = deferred<void>()
  close = vi.fn(() => {
    if (!deferClose) { this.state = 'closed'; this.closed.resolve() }
    return this.closed.promise
  })
  resume = vi.fn(async () => { this.state = 'running' })
  createGain = makeNode
  createMediaStreamSource = vi.fn(() => makeNode())
  createAnalyser = () => ({
    ...makeNode(), fftSize: 512, frequencyBinCount: 256,
    getByteTimeDomainData: (buffer: Uint8Array) => buffer.fill(128),
    getFloatTimeDomainData: (buffer: Float32Array) => buffer.fill(0),
    getByteFrequencyData: (buffer: Uint8Array) => buffer.fill(0),
  })
  constructor() { contexts.push(this) }
}

function makeStream() {
  const track = { stop: vi.fn() }
  return { track, getTracks: () => [track] }
}
const previewCaptures: { constraints: MediaStreamConstraints; stream: ReturnType<typeof makeStream> }[] = []
let pendingCapture: ReturnType<typeof deferred<ReturnType<typeof makeStream>>> | null = null
let pendingProbe: ReturnType<typeof deferred<ReturnType<typeof makeStream>>> | null = null
let captureError = false

beforeEach(() => {
  contexts.length = 0
  previewCaptures.length = 0
  pendingCapture = null
  pendingProbe = null
  captureError = false
  deferClose = false
  vi.stubGlobal('AudioContext', TestAudioContext)
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: {
    enumerateDevices: vi.fn(async () => []),
    getUserMedia: vi.fn(async (constraints: MediaStreamConstraints) => {
      if (constraints.video !== false) return pendingProbe ? pendingProbe.promise : makeStream()
      if (captureError) throw new Error('Microphone unavailable')
      const stream = makeStream()
      previewCaptures.push({ constraints, stream })
      return pendingCapture ? pendingCapture.promise : stream
    }),
  } })
})
afterEach(() => {
  cleanup()
  for (const ctx of contexts) ctx.closed.resolve()
  vi.unstubAllGlobals()
})

function openSettings() {
  render(<MemoryRouter><SettingsModal onClose={vi.fn()} initialTab="voice" /></MemoryRouter>)
  fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
}

describe('microphone preview switching', () => {
  it('waits for the old audio context to close before opening the next capture', async () => {
    openSettings()
    await waitFor(() => expect(previewCaptures).toHaveLength(1))
    deferClose = true
    fireEvent.click(screen.getByRole('button', { name: 'Умное' }))
    await act(async () => {})
    expect(previewCaptures[0].stream.track.stop).toHaveBeenCalledOnce()
    expect(contexts[0].close).toHaveBeenCalledOnce()
    expect(previewCaptures).toHaveLength(1)
    contexts[0].state = 'closed'
    await act(async () => { contexts[0].closed.resolve() })
    await waitFor(() => expect(previewCaptures).toHaveLength(2))
    expect(previewCaptures[1].constraints.audio).toMatchObject({
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    })
    expect(contexts[1].resume).toHaveBeenCalled()
  })

  it('releases a late old microphone request and starts only the latest selected mode', async () => {
    const late = deferred<ReturnType<typeof makeStream>>()
    pendingCapture = late
    openSettings()
    await waitFor(() => expect(previewCaptures).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Умное' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сильное' }))
    fireEvent.click(screen.getByRole('button', { name: 'Выкл' }))
    await act(async () => {})
    expect(previewCaptures).toHaveLength(1)
    pendingCapture = null
    const oldStream = makeStream()
    await act(async () => { late.resolve(oldStream) })
    await waitFor(() => expect(previewCaptures).toHaveLength(2))
    expect(oldStream.track.stop).toHaveBeenCalledOnce()
    expect(previewCaptures[1].constraints.audio).toMatchObject({
      echoCancellation: false, noiseSuppression: false, autoGainControl: true,
    })
    expect(contexts).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Остановить' })).toBeTruthy()
  })

  it('drains the device permission probe before beginning self-monitoring', async () => {
    const probe = deferred<ReturnType<typeof makeStream>>()
    pendingProbe = probe
    openSettings()
    await act(async () => {})
    expect(contexts).toHaveLength(0)
    expect(previewCaptures).toHaveLength(0)
    const probeStream = makeStream()
    await act(async () => { probe.resolve(probeStream) })
    await waitFor(() => expect(previewCaptures).toHaveLength(1))
    expect(probeStream.track.stop).toHaveBeenCalledOnce()
  })

  it('uses a fresh single graph through all four modes and when returning to Smart', async () => {
    openSettings()
    await waitFor(() => expect(previewCaptures).toHaveLength(1))
    const modes = ['Умное', 'Сильное', 'Выкл', 'Обычное', 'Умное']
    for (const [index, mode] of modes.entries()) {
      const oldContext = contexts.at(-1)!
      fireEvent.click(screen.getByRole('button', { name: mode }))
      await waitFor(() => expect(previewCaptures).toHaveLength(index + 2))
      expect(oldContext.close).toHaveBeenCalledOnce()
      expect(previewCaptures[index].stream.track.stop).toHaveBeenCalledOnce()
      const neural = mode === 'Умное' || mode === 'Сильное'
      expect(previewCaptures[index + 1].constraints.audio).toMatchObject({
        echoCancellation: false, noiseSuppression: mode === 'Обычное', autoGainControl: !neural,
      })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Остановить' }))
    expect(contexts.every(ctx => ctx.close.mock.calls.length === 1)).toBe(true)
    expect(previewCaptures.every(capture => capture.stream.track.stop.mock.calls.length === 1)).toBe(true)
  })

  it('waits for release even when Stop and Check are pressed again immediately', async () => {
    openSettings()
    await waitFor(() => expect(previewCaptures).toHaveLength(1))
    deferClose = true
    fireEvent.click(screen.getByRole('button', { name: 'Остановить' }))
    fireEvent.click(screen.getByRole('button', { name: 'Проверить' }))
    await act(async () => {})
    expect(previewCaptures).toHaveLength(1)
    await act(async () => { contexts[0].closed.resolve() })
    await waitFor(() => expect(previewCaptures).toHaveLength(2))
  })

  it('closes a partial graph and restores Check when microphone acquisition fails', async () => {
    captureError = true
    openSettings()
    await waitFor(() => expect(contexts).toHaveLength(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Проверить' })).toBeTruthy())
    expect(contexts[0].close).toHaveBeenCalledOnce()
  })
})

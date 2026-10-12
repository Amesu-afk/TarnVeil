// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { useVoice, type AudioProcessing } from './useVoice'
import type { TarnMediaTransportOptions } from '../lib/net/tarnMediaTransport'

const transportState = vi.hoisted(() => ({
  instances: [] as { options: TarnMediaTransportOptions; restartMicrophone: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> }[],
}))
vi.mock('../lib/net/api', () => ({ api: { mediaSession: vi.fn(async () => ({ backend: 'tarnmedia', token: 'qa', url: 'ws://local.test', protocolVersion: 1 })) } }))
vi.mock('../lib/net/tarnMediaTransport', () => ({
  TarnMediaTransport: class {
    constructor(_session: unknown, public options: TarnMediaTransportOptions) { transportState.instances.push(this) }
    connect = vi.fn(async () => { this.options.onConnected() })
    close = vi.fn()
    restartMicrophone = vi.fn(async () => {})
    resumeAudio = vi.fn(async () => {})
    setTransmitPolicy = vi.fn()
    setAudioContainer = vi.fn()
  },
}))
const base: AudioProcessing = {
  noiseSuppression: 'smartnet', echoCancellation: true, autoGainControl: true,
  ownVoiceOnly: false, clickSuppression: false,
}
beforeEach(() => { transportState.instances = []; localStorage.clear() })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('useVoice: retired beta preference', () => {
  it('ignores old preview changes and switches noise modes without replacing the connection', async () => {
    const onError = vi.fn()
    const view = renderHook(({ preview, mode }) => {
      const saved = { ...base, noiseSuppression: mode, smartnetPreview: preview }
      return useVoice('room-a', 'qa', undefined, undefined, saved, undefined, undefined, onError)
    }, { initialProps: { preview: true, mode: base.noiseSuppression } })
    await waitFor(() => expect(transportState.instances, onError.mock.calls.map(([e]) => String(e)).join('; ')).toHaveLength(1))
    expect(view.result.current.isConnected, onError.mock.calls.map(([e]) => String(e)).join('; ')).toBe(true)
    const transport = transportState.instances[0]
    expect(transport.options.audioProcessing).not.toHaveProperty('smartnetPreview')
    view.rerender({ preview: false, mode: 'smartnet' })
    expect(transport.restartMicrophone).not.toHaveBeenCalled()
    view.rerender({ preview: false, mode: 'browser' })
    await waitFor(() => expect(transport.restartMicrophone).toHaveBeenCalledWith(undefined, expect.objectContaining({ noiseSuppression: 'browser' })))
    expect(transportState.instances).toHaveLength(1)
    expect(transport.connect).toHaveBeenCalledOnce()
    expect(transport.close).not.toHaveBeenCalled()
  })
})

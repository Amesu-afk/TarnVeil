// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useVoice } from './useVoice'
import type { TarnMediaTransportOptions } from '../lib/net/tarnMediaTransport'

const transportState = vi.hoisted(() => ({
  instances: [] as Array<{
    options: TarnMediaTransportOptions
    calls: string[]
    connect: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
    setMuted: ReturnType<typeof vi.fn>
    setDeafened: ReturnType<typeof vi.fn>
    setCameraEnabled: ReturnType<typeof vi.fn>
  }>,
  mediaSession: vi.fn(),
}))

vi.mock('../lib/net/api', () => ({ api: { mediaSession: transportState.mediaSession } }))
vi.mock('../lib/net/tarnMediaTransport', () => ({
  TarnMediaTransport: class {
    options: TarnMediaTransportOptions
    calls: string[] = []
    constructor(_session: unknown, options: TarnMediaTransportOptions) {
      this.options = options
      transportState.instances.push(this as never)
    }
    connect = vi.fn(async () => {
      this.calls.push('connect')
      this.options.onConnected()
    })
    close = vi.fn()
    setMuted = vi.fn(async (muted: boolean) => { this.calls.push(`muted:${muted}`) })
    setDeafened = vi.fn((deafened: boolean) => { this.calls.push(`deafened:${deafened}`) })
    setCameraEnabled = vi.fn(async (enabled: boolean) => { this.calls.push(`camera:${enabled}`) })
    resumeAudio = vi.fn(async () => {})
    setTransmitPolicy = vi.fn()
    setAudioContainer = vi.fn()
  },
}))

const session = { backend: 'tarnmedia', token: 'qa', url: 'ws://local.test', protocolVersion: 1 }

beforeEach(() => {
  transportState.instances = []
  transportState.mediaSession.mockReset()
  transportState.mediaSession.mockResolvedValue(session)
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('useVoice reconnect', () => {
  it('restores mute and deafen on the new transport before it connects', async () => {
    const view = renderHook(() => useVoice('room-a', 'qa'))
    await waitFor(() => expect(transportState.instances).toHaveLength(1))
    const first = transportState.instances[0]
    await waitFor(() => expect(view.result.current.isConnected).toBe(true))

    await act(async () => { await view.result.current.toggleDeafen() })
    expect(view.result.current.deafened).toBe(true)
    expect(view.result.current.muted).toBe(true)

    act(() => first.options.onDisconnected(new Error('network lost')))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3100))
    })
    await waitFor(() => expect(transportState.instances).toHaveLength(2))

    const rejoined = transportState.instances[1]
    expect(rejoined.setDeafened).toHaveBeenCalledWith(true)
    expect(rejoined.setMuted).toHaveBeenCalledWith(true)
    expect(rejoined.calls.indexOf('deafened:true')).toBeGreaterThanOrEqual(0)
    expect(rejoined.calls.indexOf('muted:true')).toBeGreaterThanOrEqual(0)
    expect(rejoined.calls.indexOf('deafened:true')).toBeLessThan(rejoined.calls.indexOf('connect'))
    expect(rejoined.calls.indexOf('muted:true')).toBeLessThan(rejoined.calls.indexOf('connect'))
    expect(view.result.current.deafened).toBe(true)
    expect(view.result.current.muted).toBe(true)
  })
  it('returns the camera after a reconnect when it was on before the drop', async () => {
    const view = renderHook(() => useVoice('room-a', 'qa'))
    await waitFor(() => expect(transportState.instances).toHaveLength(1))
    await waitFor(() => expect(view.result.current.isConnected).toBe(true))
    const first = transportState.instances[0]
    await act(async () => {
      first.options.onVideos([
        { id: 'local:camera', participantId: 'me', source: 'camera', isLocal: true, track: {} as never },
      ])
    })
    await waitFor(() => expect(view.result.current.cameraOn).toBe(true))

    act(() => first.options.onDisconnected(new Error('network lost')))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3100))
    })
    await waitFor(() => expect(transportState.instances).toHaveLength(2))

    const rejoined = transportState.instances[1]
    await waitFor(() => expect(rejoined.setCameraEnabled).toHaveBeenCalledWith(true, undefined))
    expect(rejoined.calls.indexOf('connect')).toBeLessThan(rejoined.calls.indexOf('camera:true'))
  })

  it('resets mute and deafen for a new call', async () => {
    const view = renderHook(({ roomId }) => useVoice(roomId, 'qa'), { initialProps: { roomId: 'room-a' } })
    await waitFor(() => expect(transportState.instances).toHaveLength(1))
    await waitFor(() => expect(view.result.current.isConnected).toBe(true))
    await act(async () => { await view.result.current.toggleDeafen() })
    expect(view.result.current.deafened).toBe(true)

    view.rerender({ roomId: 'room-b' })
    await waitFor(() => expect(transportState.instances).toHaveLength(2))
    await waitFor(() => expect(view.result.current.isConnected).toBe(true))
    expect(view.result.current.deafened).toBe(false)
    expect(view.result.current.muted).toBe(false)
    expect(transportState.instances[1].setDeafened).not.toHaveBeenCalled()
    expect(transportState.instances[1].setMuted).not.toHaveBeenCalled()
  })
})

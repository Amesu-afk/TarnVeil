// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import VoiceBar from './VoiceBar'

const voice = vi.hoisted(() => ({ voiceChannelId: 'room', callPeer: null, voiceLabel: 'Комната', micError: null, isConnected: true, screenOn: false, muted: false, deafened: false, toggleMute: vi.fn(), toggleDeafen: vi.fn(), toggleScreen: vi.fn(), leave: vi.fn() }))
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => voice }))
beforeEach(() => { voice.screenOn = false; voice.isConnected = true; vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn() } }) })
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

describe('единая панель управления голосом', () => {
  it('запускает демонстрацию из общей панели, даже когда она ещё не включена', () => {
    render(<VoiceBar />)
    const button = screen.getByRole('button', { name: 'Показать экран' })
    expect((button as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button)
    expect(voice.toggleScreen).toHaveBeenCalledTimes(1)
  })
  it('ждёт соединения перед стартом, но оставляет остановку действующего захвата доступной', () => {
    voice.isConnected = false
    const view = render(<VoiceBar />)
    expect((screen.getByRole('button', { name: 'Показать экран' }) as HTMLButtonElement).disabled).toBe(true)
    voice.screenOn = true
    view.rerender(<VoiceBar />)
    const stop = screen.getByRole('button', { name: 'Остановить демонстрацию' })
    expect((stop as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(stop)
    expect(voice.toggleScreen).toHaveBeenCalledTimes(1)
  })
})

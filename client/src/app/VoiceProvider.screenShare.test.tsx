// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { VoiceProvider, useVoiceCtx } from './VoiceProvider'
import { SCREEN_SHARE_STORAGE_KEY } from '../lib/screenShare'

const voice = vi.hoisted(() => ({
  screenOn: false,
  isConnected: true,
  setScreenEnabled: vi.fn(async () => {}),
  toggleScreen: vi.fn(async () => {}),
  setAudioContainer: vi.fn(),
  participants: [],
  setSpatialGains: vi.fn(),
}))

const socket = vi.hoisted(() => {
  const handlers: Record<string, (...args: unknown[]) => void> = {}
  const result = {
    connected: true,
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => { handlers[event] = handler }),
    off: vi.fn(),
    emit: vi.fn((event: string, ...args: unknown[]) => {
      if (event === 'voice_join') {
        const ack = args[1] as (error: null, result: { ok: boolean }) => void
        ack(null, { ok: true })
      }
    }),
    timeout: vi.fn(),
  }
  result.timeout.mockReturnValue(result)
  return result
})

vi.mock('./AppContext', () => ({ useAppCtx: () => ({ token: 'test-token', user: { id: 'alice', username: 'alice' } }) }))
vi.mock('./AppData', () => ({ useAppData: () => ({ socket, servers: [], nameOf: () => 'Алиса' }) }))
vi.mock('../hooks/useVoice', () => ({
  useVoice: () => voice,
  DEFAULT_VOICE_TUNING: { inputMode: 'voice', vadThreshold: 0, micGain: 100, pttKey: 'Space' },
}))
vi.mock('../hooks/useSpatial', () => ({ useSpatial: () => ({}) }))
vi.mock('../lib/audio/nativeCallAudio', () => ({ setNativeCallAudioActive: vi.fn(async () => {}) }))
vi.mock('../lib/sounds', () => ({ startRingtone: vi.fn(), stopRingtone: vi.fn() }))

function Controls() {
  const value = useVoiceCtx()
  return <>
    <button onClick={() => value.joinChannel('room-a', 'Комната')}>Войти в комнату</button>
    <button onClick={value.toggleScreen}>Демонстрация</button>
    <button onClick={value.leave}>Выйти из комнаты</button>
  </>
}

function enterRoom() {
  const view = render(<VoiceProvider><Controls /></VoiceProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Войти в комнату' }))
  return view
}

beforeEach(() => {
  voice.screenOn = false
  voice.isConnected = true
  voice.setScreenEnabled.mockResolvedValue(undefined)
  localStorage.clear()
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: vi.fn() } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('запуск демонстрации через общий голосовой контекст', () => {
  it('сначала открывает настройки, затем запускает выбранный профиль и запоминает его', async () => {
    enterRoom()
    fireEvent.click(screen.getByRole('button', { name: 'Демонстрация' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(voice.setScreenEnabled).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Разрешение'), { target: { value: '1440' } })
    fireEvent.change(screen.getByLabelText('Частота кадров'), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Передавать звук' }))
    fireEvent.click(screen.getByRole('button', { name: 'Начать демонстрацию' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const settings = { resolution: 1440, frameRate: 60, audio: false }
    expect(voice.setScreenEnabled).toHaveBeenCalledWith(true, settings)
    expect(JSON.parse(localStorage.getItem(SCREEN_SHARE_STORAGE_KEY)!)).toEqual(settings)
    fireEvent.click(screen.getByRole('button', { name: 'Демонстрация' }))
    expect((screen.getByLabelText('Разрешение') as HTMLSelectElement).value).toBe('1440')
    expect((screen.getByLabelText('Частота кадров') as HTMLSelectElement).value).toBe('60')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
  })

  it('повторное нажатие при активном показе останавливает его без настроек', () => {
    voice.screenOn = true
    enterRoom()
    fireEvent.click(screen.getByRole('button', { name: 'Демонстрация' }))
    expect(voice.toggleScreen).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('при отмене ожидающего выбора отменяет захват и закрывает окно', async () => {
    let finish!: () => void
    voice.setScreenEnabled.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    enterRoom()
    fireEvent.click(screen.getByRole('button', { name: 'Демонстрация' }))
    fireEvent.click(screen.getByRole('button', { name: 'Начать демонстрацию' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(voice.setScreenEnabled).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    finish()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('выход из комнаты закрывает настройки и не открывает их при повторном входе', () => {
    enterRoom()
    fireEvent.click(screen.getByRole('button', { name: 'Демонстрация' }))
    fireEvent.click(screen.getByRole('button', { name: 'Выйти из комнаты' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Войти в комнату' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('повреждённые сохранённые настройки заменяет безопасными значениями', () => {
    localStorage.setItem(SCREEN_SHARE_STORAGE_KEY, JSON.stringify({ resolution: 8000, frameRate: 240, audio: 'yes' }))
    enterRoom()
    fireEvent.click(screen.getByRole('button', { name: 'Демонстрация' }))
    expect((screen.getByLabelText('Разрешение') as HTMLSelectElement).value).toBe('1080')
    expect((screen.getByLabelText('Частота кадров') as HTMLSelectElement).value).toBe('30')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
  })
})

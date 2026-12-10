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

const mobileAudio = vi.hoisted(() => ({ active: false }))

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
  DEFAULT_VOICE_TUNING: { inputMode: 'voice', vadThreshold: 12, micGain: 100, pttKey: 'Space' },
}))
vi.mock('../hooks/useSpatial', () => ({ useSpatial: () => ({}) }))
vi.mock('../lib/audio/nativeCallAudio', () => ({ setNativeCallAudioActive: vi.fn(async () => {}) }))
vi.mock('../lib/platform/mobileAudio', () => ({ isMobileAudioPath: () => mobileAudio.active }))
vi.mock('../lib/sounds', () => ({ startRingtone: vi.fn(() => Promise.resolve(true)), stopRingtone: vi.fn() }))

function Controls() {
  const value = useVoiceCtx()
  return <>
    <output data-testid="processing">{JSON.stringify(value.audioProcessing)}</output>
    <output data-testid="tuning">{JSON.stringify(value.voiceTuning)}</output>
    <button onClick={() => value.setAudioProcessing({ ...value.audioProcessing, noiseSuppression: 'smartnet' })}>Умное</button>
    <button onClick={() => value.setAudioProcessing({ ...value.audioProcessing, noiseSuppression: 'browser' })}>Обычное</button>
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
  mobileAudio.active = false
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

describe('обычный режим «Умное» после принятия тихой речи', () => {
  it.each([undefined, 'true', 1])('uses the new default for an absent or malformed preference: %s', stored => {
    localStorage.setItem('audioProcessing', JSON.stringify({ noiseSuppression: 'smartnet', smartnetPreview: stored }))
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!).noiseSuppression).toBe('smartnet')
    expect(JSON.parse(screen.getByTestId('processing').textContent!)).not.toHaveProperty('smartnetPreview')
  })

  it.each([true, false])('ignores the retired beta preference without changing the Smart mode: %s', stored => {
    localStorage.setItem('audioProcessing', JSON.stringify({ noiseSuppression: 'smartnet', smartnetPreview: stored }))
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!).noiseSuppression).toBe('smartnet')
    expect(JSON.parse(screen.getByTestId('processing').textContent!)).not.toHaveProperty('smartnetPreview')
  })

  it.each([null, '{broken', 'null'])('starts a desktop with the accepted profile when settings cannot be read: %s', raw => {
    if (raw !== null) localStorage.setItem('audioProcessing', raw)
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!)).toMatchObject({
      noiseSuppression: 'smartnet',
    })
  })

  it.each([null, '{broken', 'null', JSON.stringify({ noiseSuppression: 'smartnet', smartnetPreview: true })])('retains the mobile system path even when settings cannot be read: %s', raw => {
    mobileAudio.active = true
    if (raw !== null) localStorage.setItem('audioProcessing', raw)
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!)).toMatchObject({
      noiseSuppression: 'browser', echoCancellation: true, autoGainControl: true,
    })
    expect(JSON.parse(screen.getByTestId('processing').textContent!)).not.toHaveProperty('smartnetPreview')
  })

  it('drops the retired preference when saving and preserves the chosen noise mode across reload', () => {
    localStorage.setItem('audioProcessing', JSON.stringify({ noiseSuppression: 'smartnet', smartnetPreview: false }))
    localStorage.setItem('audioProcessing.neuralDefault', '1')
    const first = render(<VoiceProvider><Controls /></VoiceProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Умное' }))
    expect(JSON.parse(localStorage.getItem('audioProcessing')!)).not.toHaveProperty('smartnetPreview')
    first.unmount()
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!).noiseSuppression).toBe('smartnet')
    fireEvent.click(screen.getByRole('button', { name: 'Обычное' }))
    expect(JSON.parse(localStorage.getItem('audioProcessing')!).noiseSuppression).toBe('browser')
    cleanup()
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!).noiseSuppression).toBe('browser')
  })

  it.each(['off', 'browser', 'deep'])('preserves an explicit different mode after beta removal: %s', noiseSuppression => {
    localStorage.setItem('audioProcessing.neuralDefault', '1')
    localStorage.setItem('audioProcessing', JSON.stringify({ noiseSuppression, smartnetPreview: true }))
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('processing').textContent!).noiseSuppression).toBe(noiseSuppression)
  })
})

describe('порог активации по умолчанию', () => {
  it('новый пользователь получает порог 12', () => {
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('tuning').textContent!).vadThreshold).toBe(12)
  })

  it('сохранённый прежний дефолт 0 переносится один раз и переживает перезапуск', () => {
    localStorage.setItem('voiceTuning', JSON.stringify({ inputMode: 'voice', vadThreshold: 0, micGain: 120, pttKey: 'Space' }))
    const first = render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('tuning').textContent!)).toMatchObject({ vadThreshold: 12, micGain: 120 })
    expect(localStorage.getItem('voiceTuning.vadDefault12')).toBe('1')
    expect(JSON.parse(localStorage.getItem('voiceTuning')!).vadThreshold).toBe(12)
    first.unmount()
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('tuning').textContent!).vadThreshold).toBe(12)
  })

  it('после миграции осознанный ноль не возвращается миграцией', () => {
    localStorage.setItem('voiceTuning.vadDefault12', '1')
    localStorage.setItem('voiceTuning', JSON.stringify({ inputMode: 'voice', vadThreshold: 0, micGain: 100, pttKey: 'Space' }))
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('tuning').textContent!).vadThreshold).toBe(0)
  })

  it('явно выбранный порог не трогается', () => {
    localStorage.setItem('voiceTuning', JSON.stringify({ inputMode: 'voice', vadThreshold: 30, micGain: 100, pttKey: 'Space' }))
    render(<VoiceProvider><Controls /></VoiceProvider>)
    expect(JSON.parse(screen.getByTestId('tuning').textContent!).vadThreshold).toBe(30)
  })
})

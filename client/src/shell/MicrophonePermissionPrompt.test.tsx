// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import MicrophonePermissionPrompt from './MicrophonePermissionPrompt'

const platform = vi.hoisted(() => ({ native: false, desktop: false }))
const retryMicrophone = vi.fn<() => Promise<boolean>>()
const clearDeviceError = vi.fn()
const voice = {
  voiceChannelId: 'call:user-2',
  micIssue: 'permission-denied' as 'permission-denied' | 'not-found' | 'unavailable' | null,
  deviceError: null as string | null,
  retryMicrophone,
  clearDeviceError,
}

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => platform.native },
}))

vi.mock('../lib/platform/platform', () => ({
  get IS_DESKTOP() { return platform.desktop },
}))

vi.mock('../app/VoiceProvider', () => ({
  useVoiceCtx: () => voice,
}))

afterEach(() => {
  cleanup()
  platform.native = false
  platform.desktop = false
  voice.voiceChannelId = 'call:user-2'
  voice.micIssue = 'permission-denied'
  voice.deviceError = null
  retryMicrophone.mockReset()
  clearDeviceError.mockReset()
})

describe('MicrophonePermissionPrompt', () => {
  it('shows browser instructions after microphone permission is denied', () => {
    render(<MicrophonePermissionPrompt />)

    expect(screen.getByRole('alert').textContent).toContain('Разрешите доступ к микрофону')
    expect(screen.getByText(/Микрофон → Разрешить/)).toBeTruthy()
  })

  it('retries microphone capture from a user gesture', async () => {
    retryMicrophone.mockResolvedValue(true)
    render(<MicrophonePermissionPrompt />)

    fireEvent.click(screen.getByRole('button', { name: 'Проверить микрофон' }))

    await waitFor(() => expect(retryMicrophone).toHaveBeenCalledTimes(1))
  })

  it('explains when the browser has already remembered the block', async () => {
    retryMicrophone.mockResolvedValue(false)
    render(<MicrophonePermissionPrompt />)

    fireEvent.click(screen.getByRole('button', { name: 'Проверить микрофон' }))

    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      expect.stringContaining('Не удалось получить доступ'),
    )
  })

  it('points a native app to system settings instead of browser controls', () => {
    platform.native = true
    render(<MicrophonePermissionPrompt />)

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Нет доступа к микрофону')
    expect(alert.textContent).toContain('настройках системы')
    expect(alert.textContent).not.toContain('Микрофон → Разрешить')
  })

  it('reports a missing microphone on any platform', () => {
    voice.micIssue = 'not-found'
    platform.native = true
    render(<MicrophonePermissionPrompt />)

    expect(screen.getByRole('alert').textContent).toContain('Микрофон недоступен')
  })

  it('shows camera/screen/device errors and clears them on close', () => {
    voice.micIssue = null
    voice.deviceError = 'Не удалось включить камеру. Проверьте разрешение и устройство.'
    render(<MicrophonePermissionPrompt />)

    expect(screen.getByRole('alert').textContent).toContain('Не удалось включить камеру')
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(clearDeviceError).toHaveBeenCalledTimes(1)
  })
})

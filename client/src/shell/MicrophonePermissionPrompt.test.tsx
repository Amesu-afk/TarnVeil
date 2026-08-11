// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import MicrophonePermissionPrompt from './MicrophonePermissionPrompt'

const platform = vi.hoisted(() => ({ native: false, desktop: false }))
const retryMicrophone = vi.fn<() => Promise<boolean>>()
const voice = {
  voiceChannelId: 'call:user-2',
  micIssue: 'permission-denied' as const,
  retryMicrophone,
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
  retryMicrophone.mockReset()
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
      expect.stringContaining('Браузер не разрешил доступ автоматически'),
    )
  })

  it('does not show the browser hint in a native app', () => {
    platform.native = true
    render(<MicrophonePermissionPrompt />)

    expect(screen.queryByRole('alert')).toBeNull()
  })
})

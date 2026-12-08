// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SettingsAboutPanel from './SettingsAboutPanel'

const controls = vi.hoisted(() => ({
  copyText: vi.fn(async (_text: string) => true)
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ token: 'local-test' })
}))
vi.mock('../components/DesktopUpdatePrompt', () => ({
  useDesktopUpdate: () => ({ installedVersion: '4.0.6' })
}))
vi.mock('../components/AndroidUpdatePrompt', () => ({
  useAndroidUpdate: () => ({ installedVersion: null })
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'web' }
}))
vi.mock('../lib/net/api', () => ({
  api: {
    serverVersion: vi.fn(async () => ({ version: '4.0.6', commit: 'abc1234', startedAt: '' }))
  },
  IS_ELECTRON: false,
  IS_TAURI: false
}))
vi.mock('../lib/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/ui')>()),
  copyText: controls.copyText
}))

afterEach(() => {
  cleanup()
  controls.copyText.mockClear()
})

describe('SettingsAboutPanel', () => {
  it('показывает версию приложения, сервера и бейдж установленной версии', async () => {
    render(<SettingsAboutPanel />)
    expect(await screen.findByText('4.0.6 · abc1234')).toBeTruthy()
    expect(screen.getByText(/4\.0\.6 · Веб/)).toBeTruthy()
    expect(await screen.findByText('установлена')).toBeTruthy()
  })

  it('копирование для поддержки отправляет обе версии', async () => {
    render(<SettingsAboutPanel />)
    await screen.findByText('4.0.6 · abc1234')
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать для поддержки' }))
    await waitFor(() => expect(controls.copyText).toHaveBeenCalledTimes(1))
    expect(String(controls.copyText.mock.calls[0][0])).toContain('Сервер: 4.0.6 · abc1234')
    expect(await screen.findByText('Скопировано ✓')).toBeTruthy()
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AndroidUpdateProvider, useAndroidUpdate } from './AndroidUpdatePrompt'

const native = vi.hoisted(() => ({
  supported: true,
  getReleaseManifest: vi.fn(),
  downloadAndInstall: vi.fn(),
  addListener: vi.fn(async () => ({ remove: vi.fn() })),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => native.supported },
  registerPlugin: () => native,
}))
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ build: '54', version: '4.0.1' }) } }))

function Probe() {
  const update = useAndroidUpdate()
  return <><span data-testid="error">{update.error}</span><span data-testid="supported">{String(update.supported)}</span></>
}

const release = {
  versionCode: 55, versionName: '4.0.2', notes: ['Fixture update'], sha256: 'a'.repeat(64),
  downloadUrl: 'https://github.com/Amesu-afk/TarnVeil/releases/download/v4.0.2/tarnveil.apk',
}

beforeEach(() => {
  localStorage.clear()
  native.supported = true
  native.getReleaseManifest.mockResolvedValue({ manifest: release })
  native.downloadAndInstall.mockResolvedValue(undefined)
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Browser fetch must not load GitHub release metadata') }))
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

describe('Android updates through native GitHub release metadata', () => {
  it('checks natively, offers a newer version and passes the selected package and hash to Android', async () => {
    render(<AndroidUpdateProvider><Probe /></AndroidUpdateProvider>)
    await screen.findByRole('dialog', { name: 'Доступно обновление' })
    expect(native.getReleaseManifest).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(screen.getByText('Новая: 4.0.2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
    await waitFor(() => expect(native.downloadAndInstall).toHaveBeenCalledWith({ url: release.downloadUrl, sha256: release.sha256 }))
  })

  it('does not offer or query direct APK updates in the store variant', () => {
    native.supported = false
    render(<AndroidUpdateProvider><Probe /></AndroidUpdateProvider>)
    expect(screen.getByTestId('supported').textContent).toBe('false')
    expect(native.getReleaseManifest).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('rejects packages outside the release repository', async () => {
    native.getReleaseManifest.mockResolvedValue({ manifest: { ...release, downloadUrl: release.downloadUrl.replace('Amesu-afk', 'other') } })
    render(<AndroidUpdateProvider><Probe /></AndroidUpdateProvider>)
    await waitFor(() => expect(screen.getByTestId('error').textContent).not.toBe(''))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(native.downloadAndInstall).not.toHaveBeenCalled()
  })

  it('leaves the installed version alone when GitHub reports an older build', async () => {
    native.getReleaseManifest.mockResolvedValue({ manifest: { ...release, versionCode: 53, versionName: '4.0.0' } })
    render(<AndroidUpdateProvider><Probe /></AndroidUpdateProvider>)
    await waitFor(() => expect(native.getReleaseManifest).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(native.downloadAndInstall).not.toHaveBeenCalled()
  })
})

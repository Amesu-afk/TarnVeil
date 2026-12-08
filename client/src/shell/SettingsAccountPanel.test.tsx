// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SettingsAccountPanel from './SettingsAccountPanel'

const controls = vi.hoisted(() => ({
  user: { id: 'me', username: 'me-login' } as Record<string, unknown>,
  claimAccount: vi.fn(async () => ({ token: 't2', mediaToken: 'm2', user: { id: 'me', username: 'new-name' } })),
  onUserUpdate: vi.fn(),
  onTokenUpdate: vi.fn()
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({
    user: controls.user,
    token: 'local-test',
    onUserUpdate: controls.onUserUpdate,
    onLogout: vi.fn(),
    onTokenUpdate: controls.onTokenUpdate
  })
}))
vi.mock('../lib/net/api', () => ({
  api: {
    keysMe: vi.fn(async () => ({ recoveryEncPrivKey: null })),
    getSessions: vi.fn(async () => ({
      sessions: [{ id: 's1', device: 'Chrome на Windows', ip: '127.0.0.1', createdAt: '', lastSeenAt: new Date().toISOString(), current: true }]
    })),
    claimAccount: controls.claimAccount
  },
  setMediaToken: vi.fn()
}))
vi.mock('../lib/crypto/e2ee', () => ({
  countRetiredOnServer: vi.fn(async () => 0),
  createRecoveryCode: vi.fn(async () => 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE'),
  inspectRewrapOutlook: vi.fn(async () => null),
  prepareRewrapForNewPassword: vi.fn(async () => ({ encPrivKey: 'e', pubKey: 'p', escrowEncPrivKey: 's', umkPassword: 'u' })),
  recoverWithCode: vi.fn(async () => {}),
  recoveryCodeFileContents: vi.fn(() => 'file'),
  retiredKeyCount: vi.fn(() => 0),
  unlockRetiredKeys: vi.fn(async () => 0)
}))

beforeEach(() => {
  controls.user = { id: 'me', username: 'me-login' }
  controls.claimAccount.mockClear()
  controls.onUserUpdate.mockClear()
  controls.onTokenUpdate.mockClear()
})

afterEach(cleanup)

function draw() {
  return render(
    <MemoryRouter>
      <SettingsAccountPanel onClose={() => {}} />
    </MemoryRouter>
  )
}

describe('SettingsAccountPanel', () => {
  it('гость закрепляет аккаунт с новым логином и паролем', async () => {
    controls.user = { id: 'me', username: 'guest-1', isGuest: true }
    draw()
    fireEvent.change(screen.getByPlaceholderText('Логин (для входа)'), { target: { value: 'new-name' } })
    fireEvent.change(screen.getByPlaceholderText('Пароль (мин. 10 символов)'), { target: { value: 'NewPassword123!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Закрепить аккаунт' }))

    await waitFor(() => expect(controls.claimAccount).toHaveBeenCalledWith(
      'new-name', 'NewPassword123!', 'local-test', 'e', 'p', 's'
    ))
    expect(controls.onTokenUpdate).toHaveBeenCalledWith('t2')
    expect(await screen.findByText(/Аккаунт закреплён/)).toBeTruthy()
  })

  it('обычный аккаунт видит список устройств и кнопку кода восстановления', async () => {
    draw()
    expect(await screen.findByText('Chrome на Windows')).toBeTruthy()
    expect(screen.getByText('это устройство')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Создать код восстановления аккаунта' })).toBeTruthy()
  })
})

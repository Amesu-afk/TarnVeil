// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SettingsPrivacyPanel from './SettingsPrivacyPanel'

const controls = vi.hoisted(() => ({
  hasKeys: true,
  blocked: [{ id: 'u2', username: 'anna', displayName: 'Анна', avatarUrl: null }],
  unblock: vi.fn(async () => {})
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ user: { id: 'me', username: 'me' }, token: 'local-test' })
}))
vi.mock('../lib/net/api', () => ({
  api: {
    listBlocks: vi.fn(async () => ({ blocked: controls.blocked })),
    unblockUser: controls.unblock
  },
  appOrigin: () => 'https://tarnveil.test'
}))
vi.mock('../i18n/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'ru' }),
  privacyPolicyPath: () => '/privacy'
}))
vi.mock('../lib/crypto/e2ee', () => ({
  hasSecretKeysLocally: vi.fn(async () => controls.hasKeys),
  rotateSecretRecoveryCode: vi.fn(async () => 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE'),
  secretRecoveryCodeFileContents: vi.fn(() => 'file')
}))

beforeEach(() => {
  controls.hasKeys = true
  controls.blocked = [{ id: 'u2', username: 'anna', displayName: 'Анна', avatarUrl: null }]
  controls.unblock.mockClear()
})

afterEach(cleanup)

describe('SettingsPrivacyPanel', () => {
  it('показывает заблокированных и снимает блокировку по кнопке', async () => {
    render(<SettingsPrivacyPanel />)
    expect(await screen.findByText('Анна')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Разблокировать' }))
    await waitFor(() => expect(controls.unblock).toHaveBeenCalledWith('u2', 'local-test'))
    await waitFor(() => expect(screen.queryByText('Анна')).toBeNull())
  })

  it('без списка показывает пустую подсказку', async () => {
    controls.blocked = []
    render(<SettingsPrivacyPanel />)
    expect(await screen.findByText('Вы никого не заблокировали')).toBeTruthy()
  })

  it('без локального ключа показывает подсказку вместо кнопки перевыпуска', async () => {
    controls.hasKeys = false
    render(<SettingsPrivacyPanel />)
    expect(await screen.findByText(/Ключа секретных чатов на этом устройстве нет/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Перевыпустить ключ восстановления' })).toBeNull()
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import Login from './Login'

const controls = vi.hoisted(() => ({
  recover: vi.fn(),
  configure: vi.fn(),
  deriveRecoveryVerifier: vi.fn(),
  recoverWithCode: vi.fn(),
  rewrapForNewPassword: vi.fn(),
  ensureMasterKey: vi.fn(),
  createRecoveryCode: vi.fn(),
}))
vi.mock('../lib/net/api', () => ({
  api: { recover: controls.recover },
  setMediaToken: vi.fn(),
  appOrigin: () => 'https://tarnveil.test',
  IS_DESKTOP: false,
}))
vi.mock('../lib/crypto/e2ee', () => ({
  bootstrapWithPassword: vi.fn(),
  configure: controls.configure,
  createRecoveryCode: controls.createRecoveryCode,
  deriveRecoveryVerifier: controls.deriveRecoveryVerifier,
  ensureMasterKey: controls.ensureMasterKey,
  extractRecoveryCode: vi.fn(),
  normalizeRecoveryCode: (text: string) => text,
  recoverWithCode: controls.recoverWithCode,
  recoveryCodeFileContents: vi.fn(),
  rewrapForNewPassword: controls.rewrapForNewPassword,
}))
vi.mock('../lib/crypto/recoveryCodeSaved', () => ({ markRecoveryCodeSaved: vi.fn(), markRecoveryCodeShown: vi.fn() }))
vi.mock('../lib/metrics', () => ({ finishMarketingConversion: vi.fn(), reachMarketingGoal: vi.fn(), stopMetrika: vi.fn() }))
vi.mock('../i18n/LanguageProvider', () => ({ useLanguage: () => ({ language: 'ru' }), privacyPolicyPath: () => '/privacy' }))
vi.mock('../i18n/LanguageSwitcher', () => ({ default: () => null }))
vi.mock('./QrLogin', () => ({ default: () => null }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }))

beforeEach(() => {
  vi.clearAllMocks()
  controls.recover.mockResolvedValue({
    token: 'recovered-token',
    mediaToken: 'media-token',
    user: { id: 'alice', username: 'alice' },
  })
  controls.deriveRecoveryVerifier.mockResolvedValue('verifier')
  controls.recoverWithCode.mockResolvedValue(undefined)
  controls.rewrapForNewPassword.mockResolvedValue(undefined)
  controls.ensureMasterKey.mockResolvedValue(undefined)
  controls.createRecoveryCode.mockResolvedValue('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')
})
afterEach(() => cleanup())

describe('перевыпуск кода после восстановления аккаунта', () => {
  it('использует уже установленный новый пароль для key mutation', async () => {
    render(<Login onAuth={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Забыли пароль?' }))
    fireEvent.change(screen.getByPlaceholderText('например, alex'), { target: { value: 'alice' } })
    fireEvent.change(screen.getByPlaceholderText('abcde-fghij-klmno-pqrst-uvwxy'), {
      target: { value: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE' },
    })
    fireEvent.change(screen.getByPlaceholderText('минимум 10 символов'), { target: { value: 'New-Password!' } })
    fireEvent.change(screen.getByPlaceholderText('повторите пароль'), { target: { value: 'New-Password!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть доступ' }))

    await waitFor(() => expect(controls.createRecoveryCode).toHaveBeenCalledWith('New-Password!'))
    expect(controls.rewrapForNewPassword).toHaveBeenCalledWith('New-Password!', 'recovered-token')
    expect(controls.ensureMasterKey).toHaveBeenCalledWith('New-Password!')
    expect(await screen.findByText('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')).toBeTruthy()
  })
})

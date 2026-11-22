// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SettingsModal from './SettingsModal'

// Перевыпуск кода восстановления секретных чатов из «Приватности»: функция
// rotateSecretRecoveryCode существовала, но была недостижима из интерфейса —
// скомпрометированный код нельзя было отозвать. Здесь проверяем сам путь:
// есть ключ на устройстве → перевыпуск показывает новый код один раз;
// ключа нет → честная подсказка вместо кнопки.

const controls = vi.hoisted(() => ({
  hasKeys: true,
  rotate: vi.fn(),
  copyText: vi.fn(),
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ user: { id: 'rot-test', username: 'rot-test' }, token: 'local-test' })
}))
vi.mock('../app/AppData', () => ({ useAppData: () => ({ statusOf: () => '', setStatus: vi.fn() }) }))
vi.mock('../components/AndroidUpdatePrompt', () => ({ useAndroidUpdate: () => ({}) }))
vi.mock('../components/DesktopUpdatePrompt', () => ({ useDesktopUpdate: () => ({}) }))
vi.mock('../i18n/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'ru' }),
  privacyPolicyPath: () => '/privacy'
}))
vi.mock('../i18n/translation', () => ({ useTranslationSettings: () => ({}) }))
vi.mock('../lib/platform/mobileAudio', () => ({ isMobileAudioPath: () => false }))
vi.mock('../lib/audio/smartnet', () => ({
  smartNetOptionsForAudioProcessing: () => ({}),
  createSmartNetNode: vi.fn()
}))
vi.mock('../lib/audio/deepFilterNet', () => ({ createDeepFilterNode: vi.fn() }))
vi.mock('../lib/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/ui')>()),
  copyText: controls.copyText
}))
vi.mock('../app/VoiceProvider', async () => {
  const { useState } = await import('react')
  return {
    useVoiceCtx: () => {
      const [audioProcessing, setAudioProcessing] = useState({})
      return {
        audioProcessing,
        setAudioProcessing,
        callStatus: null,
        incomingCall: null,
        micId: '',
        spkId: '',
        camId: '',
        setMicId: vi.fn(),
        setSpkId: vi.fn(),
        voiceTuning: {},
        setVoiceTuning: vi.fn(),
        noiseSuppressor: null,
        clickSuppressor: null
      }
    }
  }
})
vi.mock('../lib/crypto/e2ee', () => ({
  countRetiredOnServer: vi.fn(async () => 0),
  createRecoveryCode: vi.fn(),
  hasSecretKeysLocally: vi.fn(async () => controls.hasKeys),
  inspectRewrapOutlook: vi.fn(),
  prepareRewrapForNewPassword: vi.fn(),
  recoverWithCode: vi.fn(),
  recoveryCodeFileContents: vi.fn(() => ''),
  retiredKeyCount: vi.fn(() => 0),
  rotateSecretRecoveryCode: controls.rotate,
  secretRecoveryCodeFileContents: vi.fn(() => 'file'),
  unlockRetiredKeys: vi.fn()
}))

beforeEach(() => {
  controls.hasKeys = true
  controls.rotate.mockReset().mockResolvedValue('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')
  controls.copyText.mockReset()
  vi.stubGlobal('confirm', vi.fn(() => true))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function openPrivacy() {
  render(
    <MemoryRouter>
      <SettingsModal onClose={vi.fn()} initialTab="privacy" />
    </MemoryRouter>
  )
}

describe('код восстановления секретных чатов в настройках', () => {
  it('перевыпускает код и показывает новый один раз', async () => {
    openPrivacy()
    const button = await screen.findByRole('button', { name: 'Перевыпустить ключ восстановления' })
    fireEvent.click(button)

    await waitFor(() => expect(controls.rotate).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')).toBeTruthy()
    // Рядом — способы сохранить: без файла/буфера код не восстановить.
    expect(screen.getByRole('button', { name: 'Сохранить файл' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Скопировать код' }))
    await waitFor(() => expect(controls.copyText).toHaveBeenCalledWith('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE'))
    expect(await screen.findByText('Скопировано')).toBeTruthy()
  })

  it('без локального ключа кнопки нет, а подсказка объясняет почему', async () => {
    controls.hasKeys = false
    openPrivacy()
    expect(await screen.findByText(/Ключа секретных чатов на этом устройстве нет/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Перевыпустить ключ восстановления' })).toBeNull()
  })

  it('ошибка перевыпуска видна, а не проглатывается', async () => {
    controls.rotate.mockRejectedValue(new Error('Сначала восстановите ключ секретных чатов'))
    openPrivacy()
    fireEvent.click(await screen.findByRole('button', { name: 'Перевыпустить ключ восстановления' }))
    expect(await screen.findByText('Сначала восстановите ключ секретных чатов')).toBeTruthy()
    expect(screen.queryByText('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')).toBeNull()
  })
})

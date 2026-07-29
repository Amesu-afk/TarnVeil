// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ForcedPasswordChange, { forcedPasswordFormError } from './ForcedPasswordChange'

const prepareRewrap = vi.fn()
const changePassword = vi.fn()
const onUserUpdate = vi.fn()
const onTokenUpdate = vi.fn()

vi.mock('../lib/e2ee', () => ({
  activate: vi.fn(),
  prepareRewrapForNewPassword: (...args: unknown[]) => prepareRewrap(...args),
}))

vi.mock('../lib/api', () => ({
  api: { changePassword: (...args: unknown[]) => changePassword(...args) },
  setMediaToken: vi.fn(),
}))

describe('обязательная смена временного пароля', () => {
  it('требует все три поля', () => {
    expect(forcedPasswordFormError('', 'new-password', 'new-password')).toBe('Заполните все поля')
  })

  it('не разрешает оставить временный пароль', () => {
    expect(forcedPasswordFormError('temporary-42', 'temporary-42', 'temporary-42')).toBe(
      'Новый пароль должен отличаться от временного'
    )
  })

  it('проверяет подтверждение и bcrypt-лимит', () => {
    expect(forcedPasswordFormError('temporary-42', 'another-password', 'other-password')).toBe(
      'Новые пароли не совпадают'
    )
    expect(forcedPasswordFormError('temporary-42', 'я'.repeat(37), 'я'.repeat(37))).toBe(
      'Новый пароль слишком длинный (максимум 72 байта)'
    )
  })

  it('принимает корректный новый пароль', () => {
    expect(forcedPasswordFormError('temporary-42', 'my-new-password', 'my-new-password')).toBeNull()
  })
})

describe('восстановление доступа: ключ личной переписки', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  function fillAndSubmit() {
    render(
      <ForcedPasswordChange
        token="temporary-token"
        user={{ id: 'user-1', username: 'alice', mustChangePassword: true }}
        onLogout={vi.fn()}
        onUserUpdate={onUserUpdate}
        onTokenUpdate={onTokenUpdate}
      />
    )
    fireEvent.change(screen.getByLabelText('Временный пароль'), { target: { value: 'temporary-42' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить новый пароль' }))
  }

  // Единственный экран, которому разрешено создать новую пару взамен опубликованной:
  // без этого восстановление на новом устройстве вообще не завершилось бы (временный
  // пароль администратора не открывает серверный бэкап ключа).
  it('разрешает создать новую пару и отправляет обе её половины', async () => {
    prepareRewrap.mockResolvedValue({ encPrivKey: 'ZW5j', pubKey: 'cHVi' })
    changePassword.mockResolvedValue({
      token: 'fresh-token',
      mediaToken: 'fresh-media-token',
      user: { id: 'user-1', username: 'alice', mustChangePassword: false },
    })

    fillAndSubmit()

    await waitFor(() =>
      expect(prepareRewrap).toHaveBeenCalledWith('my-new-password', { allowNewKeyPair: true })
    )
    // pubKey обязан доехать вместе с encPrivKey: половина пары на сервере означала бы,
    // что собеседники шифруют в ключ, приватной части которого уже ни у кого нет.
    await waitFor(() =>
      expect(changePassword).toHaveBeenCalledWith(
        'temporary-42',
        'my-new-password',
        'temporary-token',
        'ZW5j',
        'cHVi'
      )
    )
    await waitFor(() => expect(onTokenUpdate).toHaveBeenCalledWith('fresh-token'))
    expect(onUserUpdate).toHaveBeenCalledWith(expect.objectContaining({ mustChangePassword: false }))
  })

  // Ключ подготовить не удалось — пароль менять нельзя: иначе серверный бэкап остался бы
  // зашифрованным прежним паролем, и переписка стала бы нечитаемой уже необратимо.
  it('не меняет пароль, если ключ подготовить не удалось', async () => {
    prepareRewrap.mockRejectedValue(new Error('Локальный ключ недоступен'))

    fillAndSubmit()

    expect((await screen.findByRole('alert')).textContent).toBe('Локальный ключ недоступен')
    expect(changePassword).not.toHaveBeenCalled()
    expect(onUserUpdate).not.toHaveBeenCalled()
  })
})

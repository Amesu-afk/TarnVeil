// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ForcedPasswordChange, { forcedPasswordFormError } from './ForcedPasswordChange'

const prepareRewrap = vi.fn()
const recoverWithCode = vi.fn()
const changePassword = vi.fn()
const onUserUpdate = vi.fn()
const onTokenUpdate = vi.fn()
// По умолчанию — ключ на устройстве есть: обычная смена пароля без потери истории.
const inspectRewrapOutlook = vi.fn(async () => ({
  hasHistory: true,
  keepsHistory: true,
  canUseCode: false,
  hasEscrowBackup: false,
}))

vi.mock('../lib/crypto/e2ee', () => ({
  activate: vi.fn(),
  prepareRewrapForNewPassword: (...args: unknown[]) => prepareRewrap(...args),
  recoverWithCode: (...args: unknown[]) => recoverWithCode(...args),
  inspectRewrapOutlook: () => inspectRewrapOutlook(),
  configure: vi.fn(),
  ensureMasterKey: vi.fn(async () => {}),
  extractRecoveryCode: (text: string) => text.trim(),
}))

vi.mock('../lib/net/api', async () => {
  // ApiError берём настоящий: компонент отличает по нему отказ сервера от прочих сбоев.
  const actual = await vi.importActual<typeof import('../lib/net/api')>('../lib/net/api')
  return {
    ApiError: actual.ApiError,
    api: { changePassword: (...args: unknown[]) => changePassword(...args) },
    setMediaToken: vi.fn(),
  }
})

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
    // clearAllMocks стирает вызовы, но не реализации: без явного возврата к «ключ на
    // месте» следующий тест унаследовал бы чужой прогноз и упёрся в гвард.
    inspectRewrapOutlook.mockResolvedValue({
      hasHistory: true,
      keepsHistory: true,
      canUseCode: false,
      hasEscrowBackup: false,
    })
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
    prepareRewrap.mockResolvedValue({ encPrivKey: 'ZW5j', pubKey: 'cHVi', escrowEncPrivKey: 'ZXNjcm93' })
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
        'cHVi',
        // Копия для восстановления администратором обязана уехать той же операцией,
        // иначе новая пара осталась бы без пути назад.
        'ZXNjcm93',
        // Ключ на устройстве в порядке — ротации нет, и согласие на потерю не шлём.
        false,
        // Обёртки Master Key в этом тесте нет: prepareRewrap подменён и её не возвращает.
        undefined
      )
    )
    await waitFor(() => expect(onTokenUpdate).toHaveBeenCalledWith('fresh-token'))
    expect(onUserUpdate).toHaveBeenCalledWith(expect.objectContaining({ mustChangePassword: false }))
  })

  // Код восстановления должен подняться раньше перешифровки: иначе ветка увидит,
  // что локального ключа нет, и создаст новую пару, потеряв прежнюю переписку.
  it('сначала поднимает ключ по коду восстановления, потом перешифровывает', async () => {
    const order: string[] = []
    recoverWithCode.mockImplementation(async () => { order.push('recover') })
    prepareRewrap.mockImplementation(async () => {
      order.push('rewrap')
      return { encPrivKey: 'ZW5j' }
    })
    changePassword.mockResolvedValue({ user: { id: 'user-1', username: 'alice', mustChangePassword: false } })

    render(
      <ForcedPasswordChange
        token="temporary-token"
        user={{ id: 'user-1', username: 'alice', mustChangePassword: true }}
        onLogout={vi.fn()}
        onUserUpdate={onUserUpdate}
        onTokenUpdate={onTokenUpdate}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'У меня есть код восстановления аккаунта' }))
    fireEvent.change(screen.getByLabelText('Временный пароль'), { target: { value: 'temporary-42' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.change(screen.getByLabelText('Код восстановления аккаунта'), { target: { value: 'k7mfp-2xqva-9hbnr-3ewzt-8cdju' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить новый пароль' }))

    await waitFor(() => expect(recoverWithCode).toHaveBeenCalledWith('k7mfp-2xqva-9hbnr-3ewzt-8cdju'))
    await waitFor(() => expect(order).toEqual(['recover', 'rewrap']))
  })

  // Неверный код не должен молча уводить в создание новой пары
  it('не меняет пароль, если код восстановления не подошёл', async () => {
    recoverWithCode.mockRejectedValue(new Error('Код не подошёл. Проверьте символы и попробуйте ещё раз'))

    render(
      <ForcedPasswordChange
        token="temporary-token"
        user={{ id: 'user-1', username: 'alice', mustChangePassword: true }}
        onLogout={vi.fn()}
        onUserUpdate={onUserUpdate}
        onTokenUpdate={onTokenUpdate}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'У меня есть код восстановления аккаунта' }))
    fireEvent.change(screen.getByLabelText('Временный пароль'), { target: { value: 'temporary-42' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.change(screen.getByLabelText('Код восстановления аккаунта'), { target: { value: 'wrong-code-here-xxxxx-yyyyy' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить новый пароль' }))

    expect((await screen.findByRole('alert')).textContent).toMatch(/Код не подошёл/)
    expect(prepareRewrap).not.toHaveBeenCalled()
    expect(changePassword).not.toHaveBeenCalled()
  })

  // Самая дорогая ошибка во всей схеме: человек получил временный пароль, зашёл с нового
  // устройства и, не зная про код, за десять секунд обнулил себе всю переписку — при том
  // что копия ключа у администратора лежала целая. Пока путь назад есть, экран обязан
  // остановиться и потребовать явного согласия.
  it('не даёт создать новую пару, пока восстановление ещё возможно', async () => {
    inspectRewrapOutlook.mockResolvedValue({
      hasHistory: true,
      keepsHistory: false,
      canUseCode: false,
      hasEscrowBackup: true,
    })

    fillAndSubmit()

    expect((await screen.findByRole('alert')).textContent).toMatch(/подтвердите, что продолжаете без него/)
    expect(prepareRewrap).not.toHaveBeenCalled()
    expect(changePassword).not.toHaveBeenCalled()
  })

  it('пропускает после явного согласия потерять прежнюю переписку', async () => {
    inspectRewrapOutlook.mockResolvedValue({
      hasHistory: true,
      keepsHistory: false,
      canUseCode: true,
      hasEscrowBackup: true,
    })
    prepareRewrap.mockResolvedValue({ encPrivKey: 'ZW5j', pubKey: 'cHVi' })
    changePassword.mockResolvedValue({ user: { id: 'user-1', username: 'alice', mustChangePassword: false } })

    render(
      <ForcedPasswordChange
        token="temporary-token"
        user={{ id: 'user-1', username: 'alice', mustChangePassword: true }}
        onLogout={vi.fn()}
        onUserUpdate={onUserUpdate}
        onTokenUpdate={onTokenUpdate}
      />
    )
    const accept = await screen.findByLabelText('Продолжить без кода, прежнюю переписку не возвращать')
    fireEvent.change(screen.getByLabelText('Временный пароль'), { target: { value: 'temporary-42' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.change(screen.getByLabelText('Повторите новый пароль'), { target: { value: 'my-new-password' } })
    fireEvent.click(accept)
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить новый пароль' }))

    await waitFor(() => expect(changePassword).toHaveBeenCalled())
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

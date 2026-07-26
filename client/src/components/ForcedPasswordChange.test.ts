import { describe, expect, it } from 'vitest'
import { forcedPasswordFormError } from './ForcedPasswordChange'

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

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import TextField from './TextField'

afterEach(cleanup)

describe('TextField', () => {
  it('связывает подпись с полем и показывает ошибку', () => {
    render(<TextField label="Логин" error="Имя занято" defaultValue="alice" />)
    const input = screen.getByLabelText('Логин') as HTMLInputElement
    expect(input.value).toBe('alice')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').textContent).toBe('Имя занято')
  })

  it('без ошибки показывает подсказку', () => {
    render(<TextField label="Пароль" hint="минимум 10 символов" type="password" />)
    expect(screen.getByText('минимум 10 символов')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

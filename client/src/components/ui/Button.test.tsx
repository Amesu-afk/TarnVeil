// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import Button from './Button'

describe('Button', () => {
  it('рисует вариант, безопасный type по умолчанию и зовёт onClick', () => {
    const onClick = vi.fn()
    render(<Button variant="danger" onClick={onClick}>Удалить</Button>)
    const button = screen.getByRole('button', { name: 'Удалить' }) as HTMLButtonElement
    expect(button.type).toBe('button')
    expect(button.className).toContain('ui-btn-danger')
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('не скрывает disabled', () => {
    render(<Button disabled>Нельзя</Button>)
    expect((screen.getByRole('button', { name: 'Нельзя' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

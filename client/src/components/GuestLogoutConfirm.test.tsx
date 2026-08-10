// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import GuestLogoutConfirm from './GuestLogoutConfirm'

// Диалог открывается кнопкой «Выйти из аккаунта» ВНУТРИ настроек. Настройки на
// мобилке — непрозрачный лист во весь экран с z-index 220, поэтому подтверждение
// обязано и портироваться в body, и нести свой класс оверлея (в CSS ему задан 230).
// Без этого гость жал «Выйти» и не видел ничего: диалог уезжал под настройки, а
// нажатие по его кнопкам перехватывал лист настроек.

afterEach(cleanup)

describe('GuestLogoutConfirm', () => {
  it('рендерится порталом в body, а не внутри вызвавшего его окна', () => {
    const { container } = render(<GuestLogoutConfirm onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(container.querySelector('.ui-modal-overlay')).toBeNull()
    expect(document.body.querySelector('.ui-modal-overlay')).not.toBeNull()
  })

  it('несёт класс оверлея, который поднимает его над настройками', () => {
    render(<GuestLogoutConfirm onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(document.querySelector('.ui-modal-overlay.guest-logout-overlay')).not.toBeNull()
  })

  it('«Всё равно выйти» подтверждает выход, «Остаться» — закрывает', () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(<GuestLogoutConfirm onConfirm={onConfirm} onClose={onClose} />)

    fireEvent.click(screen.getByText('Всё равно выйти'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Остаться'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

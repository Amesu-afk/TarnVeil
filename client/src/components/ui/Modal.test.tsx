// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import Modal from './Modal'

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('удерживает Tab в диалоге и возвращает фокус после закрытия', () => {
  const opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  const { unmount } = render(<Modal title="Настройки" onClose={() => {}}><input aria-label="Имя" /><button>Сохранить</button></Modal>)
  const dialog = screen.getByRole('dialog', { name: 'Настройки' })
  const first = within(dialog).getByRole('button', { name: 'Закрыть' })
  const last = within(dialog).getByRole('button', { name: 'Сохранить' })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(last)
  fireEvent.keyDown(document, { key: 'Tab' })
  expect(document.activeElement).toBe(first)
  opener.focus()
  expect(document.activeElement).toBe(first)
  unmount()
  expect(document.activeElement).toBe(opener)
  opener.remove()
})

it('Escape закрывает только верхний диалог и восстанавливает фокус родителя', () => {
  const parentClose = vi.fn()
  function Nested() {
    const [child, setChild] = useState(false)
    return <Modal title="Родитель" onClose={parentClose}>
      <button onClick={() => setChild(true)}>Открыть второй</button>
      {child && <Modal title="Второй" onClose={() => setChild(false)} portal><input aria-label="Поле" /></Modal>}
    </Modal>
  }
  render(<Nested />)
  const opener = screen.getByRole('button', { name: 'Открыть второй' })
  opener.focus()
  fireEvent.click(opener)
  expect(screen.getAllByRole('dialog')).toHaveLength(2)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: 'Второй' })).toBeNull()
  expect(parentClose).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(opener)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(parentClose).toHaveBeenCalledTimes(1)
})

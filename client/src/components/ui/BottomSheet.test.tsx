// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import BottomSheet from './BottomSheet'

afterEach(cleanup)

describe('BottomSheet', () => {
  it('рисует модальный диалог с заголовком и блокирует прокрутку фона', () => {
    render(<BottomSheet title="Создать" onClose={() => {}}><button>внутри</button></BottomSheet>)
    const dialog = screen.getByRole('dialog', { name: 'Создать' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('Esc и клик по фону закрывают, прокрутка восстанавливается', () => {
    const onClose = vi.fn()
    const { unmount } = render(<BottomSheet title="Создать" onClose={onClose}><button>внутри</button></BottomSheet>)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(document.querySelector('.ui-sheet-overlay') as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(2)
    unmount()
    expect(document.body.style.overflow).toBe('')
  })

  it('возвращает фокус на элемент, открывший шторку', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const { unmount } = render(<BottomSheet onClose={() => {}}><button>внутри</button></BottomSheet>)
    unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})

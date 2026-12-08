// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import Popover from './Popover'

afterEach(cleanup)

function Demo() {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  return (
    <div>
      <button ref={setAnchor} onClick={() => setOpen((value) => !value)}>меню</button>
      <Popover open={open} anchor={anchor} onClose={() => setOpen(false)}>
        <button>пункт</button>
      </Popover>
    </div>
  )
}

describe('Popover', () => {
  it('открывается по якорю, закрывается Escape и кликом вне', () => {
    render(<Demo />)
    fireEvent.click(screen.getByText('меню'))
    expect(screen.getByText('пункт')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText('пункт')).toBeNull()

    fireEvent.click(screen.getByText('меню'))
    expect(screen.getByText('пункт')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByText('пункт')).toBeNull()
  })

  it('позиционируется по точке для контекстных меню', () => {
    render(
      <Popover open point={{ x: 120, y: 80 }} onClose={() => {}}>
        <button>пункт</button>
      </Popover>
    )
    const popover = document.querySelector('.ui-popover') as HTMLElement
    expect(popover.style.top).toBe('80px')
    expect(popover.style.left).toBe('120px')
  })

  it('placement=above ставит поповер над якорем', () => {
    const anchor = document.createElement('button')
    anchor.getBoundingClientRect = () =>
      ({ top: 200, bottom: 240, left: 100, right: 300, width: 200, height: 40, x: 100, y: 200, toJSON: () => {} }) as DOMRect
    document.body.appendChild(anchor)
    render(
      <Popover open anchor={anchor} placement="above" onClose={() => {}}>
        <button>пункт</button>
      </Popover>
    )
    const popover = document.querySelector('.ui-popover') as HTMLElement
    expect(popover.style.top).toBe('194px')
    expect(popover.style.left).toBe('100px')
    expect(popover.style.transform).toContain('translateY(-100%)')
    anchor.remove()
  })

  it('клик по содержимому не закрывает', () => {
    render(<Demo />)
    fireEvent.click(screen.getByText('меню'))
    fireEvent.mouseDown(screen.getByText('пункт'))
    expect(screen.getByText('пункт')).toBeTruthy()
  })
})

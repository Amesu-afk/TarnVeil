/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ChatFileDropZone from './ChatFileDropZone'

function fileTransfer(files: File[]) {
  return { types: ['Files'], files, dropEffect: 'none' }
}

describe('ChatFileDropZone', () => {
  it('shows the plus and passes dropped files to the existing upload flow', () => {
    const onFiles = vi.fn()
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' })
    render(
      <ChatFileDropZone className="chat" onFiles={onFiles}>
        <span>Переписка</span>
      </ChatFileDropZone>,
    )
    const zone = screen.getByText('Переписка').parentElement!

    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer([file]) })
    expect(screen.getByText('Отпустите, чтобы прикрепить')).toBeTruthy()

    fireEvent.drop(zone, { dataTransfer: fileTransfer([file]) })
    expect(onFiles).toHaveBeenCalledWith([file])
    expect(screen.queryByText('Отпустите, чтобы прикрепить')).toBeNull()
  })

  it('ignores dragged text and does not accept files while disabled', () => {
    const onFiles = vi.fn()
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' })
    const { container } = render(
      <ChatFileDropZone disabled onFiles={onFiles}>
        <span>Переписка</span>
      </ChatFileDropZone>,
    )
    const zone = container.firstElementChild!

    fireEvent.dragEnter(zone, { dataTransfer: { types: ['text/plain'], files: [], dropEffect: 'none' } })
    expect(screen.queryByText('Отпустите, чтобы прикрепить')).toBeNull()

    fireEvent.dragEnter(zone, { dataTransfer: fileTransfer([file]) })
    fireEvent.drop(zone, { dataTransfer: fileTransfer([file]) })
    expect(onFiles).not.toHaveBeenCalled()
  })
})

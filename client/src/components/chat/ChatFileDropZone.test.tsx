/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ChatFileDropZone from './ChatFileDropZone'

function fileTransfer(files: File[]) {
  return { types: ['Files'], files, dropEffect: 'none' }
}

afterEach(cleanup)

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

  it.each(['items', 'files', 'both'])('attaches a pasted screenshot exposed through clipboard %s exactly once', (source) => {
    const onFiles = vi.fn()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    render(<ChatFileDropZone onFiles={onFiles}><textarea aria-label="Сообщение" /></ChatFileDropZone>)

    const allowed = fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: {
        files: source === 'items' ? [] : [screenshot],
        items: source === 'files' ? [] : [{ kind: 'file', type: 'image/png', getAsFile: () => screenshot }],
      },
    })

    expect(allowed).toBe(false)
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([screenshot])
    expect(screen.queryByText('Отпустите, чтобы прикрепить')).toBeNull()
  })

  it('leaves ordinary text paste to the message field', () => {
    const onFiles = vi.fn()
    render(<ChatFileDropZone onFiles={onFiles}><textarea aria-label="Сообщение" /></ChatFileDropZone>)

    const allowed = fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { files: [], items: [{ kind: 'string', type: 'text/plain' }] },
    })

    expect(allowed).toBe(true)
    expect(onFiles).not.toHaveBeenCalled()
  })

  it('does not attach a screenshot while uploads or message editing disable attachments', () => {
    const onFiles = vi.fn()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    render(<ChatFileDropZone disabled onFiles={onFiles}><textarea aria-label="Сообщение" /></ChatFileDropZone>)

    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [screenshot], items: [] } })

    expect(onFiles).not.toHaveBeenCalled()
  })

  it('does not attach clipboard content already handled by a child', () => {
    const onFiles = vi.fn()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    render(
      <ChatFileDropZone onFiles={onFiles}>
        <textarea aria-label="Сообщение" onPaste={(event) => event.preventDefault()} />
      </ChatFileDropZone>,
    )

    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [screenshot], items: [] } })

    expect(onFiles).not.toHaveBeenCalled()
  })

  it('does not turn paste in a chat search field into a message attachment', () => {
    const onFiles = vi.fn()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    render(<ChatFileDropZone onFiles={onFiles}><input aria-label="Поиск в чате" /></ChatFileDropZone>)

    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [screenshot], items: [] } })

    expect(onFiles).not.toHaveBeenCalled()
  })

  it('allows paste to keep an attachment pending separately from the existing file drop flow', () => {
    const onFiles = vi.fn()
    const onPasteFiles = vi.fn()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    const { container } = render(
      <ChatFileDropZone onFiles={onFiles} onPasteFiles={onPasteFiles}><textarea aria-label="Сообщение" /></ChatFileDropZone>,
    )

    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [screenshot], items: [] } })
    expect(onPasteFiles).toHaveBeenCalledExactlyOnceWith([screenshot])
    expect(onFiles).not.toHaveBeenCalled()

    fireEvent.drop(container.firstElementChild!, { dataTransfer: fileTransfer([screenshot]) })
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([screenshot])
  })
})

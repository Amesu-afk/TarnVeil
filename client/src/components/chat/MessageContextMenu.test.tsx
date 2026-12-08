// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import MessageContextMenu, { type MessageContextMenuMessage } from './MessageContextMenu'

afterEach(cleanup)

const mine: MessageContextMenuMessage = {
  id: 'm1',
  content: 'привет',
  senderId: 'me',
  pinned: false,
  reactions: [{ emoji: '👍', mine: true }]
}
const theirs: MessageContextMenuMessage = { ...mine, id: 'm2', senderId: 'other' }

function draw(message: MessageContextMenuMessage, extra: Partial<Parameters<typeof MessageContextMenu>[0]> = {}) {
  const props = {
    message,
    point: { x: 10, y: 20 },
    meId: 'me',
    onClose: vi.fn(),
    onToggleReaction: vi.fn(),
    onReply: vi.fn(),
    onTogglePin: vi.fn(),
    onDelete: vi.fn(),
    onCopy: vi.fn(),
    onEdit: vi.fn(),
    ...extra
  }
  render(<MessageContextMenu {...props} />)
  return props
}

describe('MessageContextMenu', () => {
  it('свое сообщение: правка и удаление видны, действия закрывают меню', () => {
    const props = draw(mine)
    fireEvent.click(screen.getByText('Копировать'))
    expect(props.onClose).toHaveBeenCalledTimes(1)
    expect(props.onCopy).toHaveBeenCalledWith('привет')

    fireEvent.click(screen.getByText('Изменить'))
    expect(props.onEdit).toHaveBeenCalledWith(mine)
    fireEvent.click(screen.getByText('Удалить'))
    expect(props.onDelete).toHaveBeenCalledWith(mine)
  })

  it('чужое сообщение: без правки и удаления, закрепление подписано верно', () => {
    draw(theirs)
    expect(screen.queryByText('Изменить')).toBeNull()
    expect(screen.queryByText('Удалить')).toBeNull()
    expect(screen.getByText('Закрепить')).toBeTruthy()
  })

  it('canDelete=true показывает удаление и для чужого', () => {
    draw(theirs, { canDelete: true })
    expect(screen.getByText('Удалить')).toBeTruthy()
  })
})

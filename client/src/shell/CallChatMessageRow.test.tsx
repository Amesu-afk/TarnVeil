// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import CallChatMessageRow from './CallChatMessageRow'
import { formatTime } from '../lib/format'
import type { DMMessage, PersonUser } from '../app/AppData'

// Текст с переводом и вложения — не предмет этого теста: проверяем проводку
// строки (колбэки, классы пузыря, подвал), поэтому подменяем их заглушками.
// MessageReactions оставляем настоящим.
vi.mock('../components/chat/MessageText', () => ({
  default: ({ text, render }: { text: string; render: (value: string) => ReactNode }) => <span>{render(text)}</span>
}))
vi.mock('../components/DmAttachmentView', () => ({
  default: ({ name }: { name: string }) => <div data-testid="attachment">{name}</div>
}))
vi.mock('../lib/net/api', () => ({
  fileUrl: (url: string) => `https://cdn.test${url}`
}))

afterEach(cleanup)

const me: PersonUser = { id: 'u1', username: 'me', displayName: 'Я', avatarUrl: null }
const peer: PersonUser = { id: 'u2', username: 'bob', displayName: 'Боб', avatarUrl: null }

function msg(overrides: Partial<DMMessage> = {}): DMMessage {
  return {
    id: 'm1',
    content: 'Привет в звонке!',
    createdAt: '2026-12-09T10:15:00.000Z',
    senderId: 'u2',
    recipientId: 'u1',
    sender: peer,
    ...overrides
  }
}

function draw(overrides: Partial<Parameters<typeof CallChatMessageRow>[0]> = {}) {
  const props = {
    message: msg(),
    meId: 'u1',
    peer,
    nameOf: (u: { username: string; displayName?: string | null }) => u.displayName || u.username,
    ownAvatarUrl: null,
    token: 'test-token',
    copyLabel: null,
    onCopyAction: vi.fn(),
    onShowCopyAction: vi.fn(),
    onReplyDoubleClick: vi.fn(),
    onOpenMenu: vi.fn(),
    onOpenMenuFromButton: vi.fn(),
    onToggleReaction: vi.fn(),
    onScrollToMessage: vi.fn(),
    ...overrides
  }
  const view = render(<CallChatMessageRow {...props} />)
  return { props, container: view.container }
}

describe('CallChatMessageRow', () => {
  it('рисует чужое сообщение с временем; жесты по пузырю уходят в панель с самим сообщением', () => {
    const { props, container } = draw()
    const message = props.message

    expect(screen.getByText('Привет в звонке!')).toBeTruthy()
    expect(container.querySelector('.cs-chat-msg-row')?.getAttribute('data-call-message-id')).toBe('m1')
    expect(container.querySelector('.cs-chat-msg-time')?.textContent).toBe(formatTime(message.createdAt))
    expect(container.querySelector('.cs-chat-msg-row')?.classList.contains('mine')).toBe(false)

    const bubble = container.querySelector('.cs-chat-bubble')!
    fireEvent.click(bubble)
    expect(props.onShowCopyAction).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.doubleClick(bubble)
    expect(props.onReplyDoubleClick).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.contextMenu(bubble)
    expect(props.onOpenMenu).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    expect(props.onOpenMenuFromButton).toHaveBeenCalledWith(expect.anything(), message)
  })

  it('своё прочитанное: строка mine и двойная галочка в подвале', () => {
    const { container } = draw({ message: msg({ senderId: 'u1', recipientId: 'u2', sender: me, delivery: 'read' }) })
    expect(container.querySelector('.cs-chat-msg-row')?.classList.contains('mine')).toBe(true)
    expect(screen.getByTitle('Прочитано')).toBeTruthy()
  })

  it('своё неотправленное показывает «ошибка» и без кнопки действий', () => {
    draw({ message: msg({ senderId: 'u1', recipientId: 'u2', sender: me, delivery: 'error' }) })
    expect(screen.getByText('ошибка')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('отправка: часы вместо галочки и без кнопки действий', () => {
    draw({ message: msg({ senderId: 'u1', recipientId: 'u2', sender: me, delivery: 'sending' }) })
    expect(screen.getByTitle('Отправляется')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('цитата ответа прокручивает к оригиналу, реакция — в onToggleReaction, есть «изменено»', () => {
    const { props, container } = draw({
      message: msg({
        content: 'Согласен',
        editedAt: '2026-12-09T10:20:00.000Z',
        pinned: true,
        replyTo: { id: 'm0', content: 'исходное сообщение', senderId: 'u2', sender: peer },
        reactions: [{ emoji: '👍', count: 1, mine: false }]
      })
    })

    expect(container.querySelector('.cs-chat-msg-row')?.classList.contains('pinned')).toBe(true)
    expect(screen.getByText('Боб')).toBeTruthy()
    expect(screen.getByText('исходное сообщение')).toBeTruthy()
    fireEvent.click(screen.getByText('исходное сообщение'))
    expect(props.onScrollToMessage).toHaveBeenCalledWith('m0')

    fireEvent.click(screen.getByTitle('Добавить реакцию'))
    expect(props.onToggleReaction).toHaveBeenCalledWith(props.message, '👍')

    expect(screen.getByText('изменено')).toBeTruthy()
  })

  it('пропущенный звонок собеседника — системная плашка без пузыря и действий', () => {
    const { container } = draw({ message: msg({ kind: 'missed_call', content: '' }) })
    expect(screen.getByText('Пропущенный звонок')).toBeTruthy()
    expect(container.querySelector('.ms-system')).toBeTruthy()
    expect(container.querySelector('.cs-chat-bubble')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('свой пропущенный звонок — «Вы звонили — не дозвонились»', () => {
    draw({ message: msg({ kind: 'missed_call', content: '', senderId: 'u1', recipientId: 'u2', sender: me }) })
    expect(screen.getByText('Вы звонили — не дозвонились')).toBeTruthy()
  })

  it('удалённое сообщение показывает заглушку в удалённом пузыре без кнопки действий', () => {
    const { container } = draw({ message: msg({ content: '', deletedAt: '2026-12-09T10:16:00.000Z' }) })
    expect(screen.getByText('Сообщение удалено')).toBeTruthy()
    expect(container.querySelector('.cs-chat-bubble')?.classList.contains('deleted')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('картинка — в пузыре-обводке (slim), кружок — без пузыря (circle)', () => {
    const { container } = draw({
      message: msg({
        content: '',
        attachmentUrl: '/uploads/photo.jpg',
        attachmentName: 'photo.jpg',
        attachmentType: 'image/jpeg'
      })
    })
    expect(container.querySelector('.cs-chat-bubble')?.classList.contains('slim')).toBe(true)
    expect(screen.getByTestId('attachment').textContent).toBe('photo.jpg')
  })

  it('кружок — пузырь без обводки', () => {
    const { container } = draw({
      message: msg({
        content: '',
        attachmentUrl: '/uploads/circle.webm',
        attachmentName: 'Видеосообщение.webm',
        attachmentType: 'video/webm'
      })
    })
    const bubble = container.querySelector('.cs-chat-bubble')!
    expect(bubble.classList.contains('circle')).toBe(true)
    expect(bubble.classList.contains('slim')).toBe(false)
  })

  it('подпись копирования кликабельна и уходит в onCopyAction', () => {
    const { props } = draw({ copyLabel: 'Копировать текст' })
    fireEvent.click(screen.getByRole('button', { name: /Копировать текст/ }))
    expect(props.onCopyAction).toHaveBeenCalledTimes(1)
  })
})

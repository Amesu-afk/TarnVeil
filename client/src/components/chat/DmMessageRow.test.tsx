// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import DmMessageRow from './DmMessageRow'
import { formatTime } from '../../lib/format'
import type { DMMessage, PersonUser } from '../../app/AppData'

// Текст с переводом, вложения и карточка приглашения — не предмет этого теста:
// проверяем проводку строки (колбэки, классы пузыря, плашки), поэтому подменяем
// их заглушками, а MessageReactions оставляем настоящим.
vi.mock('./MessageText', () => ({
  default: ({ text, render }: { text: string; render: (value: string) => ReactNode }) => <span>{render(text)}</span>
}))
vi.mock('../DmAttachmentView', () => ({
  default: ({ name }: { name: string }) => <div data-testid="attachment">{name}</div>
}))
vi.mock('./InviteCard', () => ({
  default: ({ code }: { code: string }) => <div data-testid="invite-card">{code}</div>
}))
vi.mock('../../lib/net/api', () => ({
  fileUrl: (url: string) => `https://cdn.test${url}`
}))

afterEach(cleanup)

const me: PersonUser = { id: 'u1', username: 'me', displayName: 'Я', avatarUrl: null }
const peer: PersonUser = { id: 'u2', username: 'anna', displayName: 'Анна', avatarUrl: null }

function msg(overrides: Partial<DMMessage> = {}): DMMessage {
  return {
    id: 'm1',
    content: 'Привет, как дела?',
    createdAt: '2026-12-09T10:15:00.000Z',
    senderId: 'u2',
    sender: peer,
    ...overrides
  }
}

function draw(overrides: Partial<Parameters<typeof DmMessageRow>[0]> = {}) {
  const props = {
    message: msg(),
    meId: 'u1',
    isDeleting: false,
    selectMode: false,
    selected: false,
    searchQuery: '',
    membersMap: new Map(),
    nameOf: (u: { username: string; displayName?: string | null }) => u.displayName || u.username,
    thread: 'main' as const,
    token: 'test-token',
    copyLabel: null,
    isMobile: false,
    onToggleSelect: vi.fn(),
    onRetry: vi.fn(),
    onToggleReaction: vi.fn(),
    onScrollToMessage: vi.fn(),
    onCopyAction: vi.fn(),
    onShowCopyAction: vi.fn(),
    onReplyDoubleClick: vi.fn(),
    onOpenMenu: vi.fn(),
    onOpenMenuFromButton: vi.fn(),
    onRowClick: vi.fn(),
    onTouchEnd: vi.fn(),
    onCallPeer: vi.fn(),
    ...overrides
  }
  const view = render(<DmMessageRow {...props} />)
  return { props, container: view.container }
}

describe('DmMessageRow', () => {
  it('рисует чужое сообщение с временем; жесты по пузырю уходят в страницу с самим сообщением', () => {
    const { props, container } = draw()
    const message = props.message

    expect(screen.getByText('Привет, как дела?')).toBeTruthy()
    expect(container.querySelector('.ms-time')?.textContent).toBe(formatTime(message.createdAt))
    expect(container.querySelector('.ms-delivery')).toBeNull()

    const bubble = container.querySelector('.ms-bubble')!
    fireEvent.mouseUp(bubble)
    expect(props.onShowCopyAction).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.doubleClick(bubble)
    expect(props.onReplyDoubleClick).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.contextMenu(bubble)
    expect(props.onOpenMenu).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    expect(props.onOpenMenuFromButton).toHaveBeenCalledWith(expect.anything(), message)
  })

  it('своё доставленное сообщение показывает галочку, прочитанное — двойную', () => {
    const { container } = draw({ message: msg({ senderId: 'u1', sender: me, delivery: 'read' }) })
    expect(container.querySelector('.ms-delivery.read')).toBeTruthy()
    expect(screen.getByTitle('Прочитано')).toBeTruthy()
  })

  it('неотправленное своё показывает кнопку повтора, а не кнопку действий', () => {
    const { props } = draw({ message: msg({ senderId: 'u1', sender: me, delivery: 'error' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Повторить отправку' }))
    expect(props.onRetry).toHaveBeenCalledWith(props.message)
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('отправка: часы вместо галочки и без кнопки действий', () => {
    const { container } = draw({ message: msg({ senderId: 'u1', sender: me, delivery: 'sending' }) })
    expect(container.querySelector('.ms-delivery.sending')).toBeTruthy()
    expect(screen.getByTitle('Отправляется')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('цитата ответа прокручивает к оригиналу, реакция — в onToggleReaction, есть метка «изменено»', () => {
    const { props } = draw({
      message: msg({
        content: 'Согласен',
        editedAt: '2026-12-09T10:20:00.000Z',
        replyTo: {
          id: 'm0',
          content: 'исходное сообщение',
          senderId: 'u2',
          sender: peer
        },
        reactions: [{ emoji: '👍', count: 1, mine: false }]
      })
    })

    expect(screen.getByText('Анна')).toBeTruthy()
    expect(screen.getByText('исходное сообщение')).toBeTruthy()
    fireEvent.click(screen.getByText('исходное сообщение'))
    expect(props.onScrollToMessage).toHaveBeenCalledWith('m0')

    fireEvent.click(screen.getByTitle('Добавить реакцию'))
    expect(props.onToggleReaction).toHaveBeenCalledWith(props.message, '👍')

    expect(screen.getByText('изменено')).toBeTruthy()
  })

  it('пропущенный звонок — системная строка с кнопкой перезвонить, а не пузырь', () => {
    const { props, container } = draw({ message: msg({ kind: 'missed_call', content: '' }) })
    expect(screen.getByText('Пропущенный звонок')).toBeTruthy()
    expect(container.querySelector('.ms-bubble')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Перезвонить' }))
    expect(props.onCallPeer).toHaveBeenCalledTimes(1)
  })

  it('свой пропущенный звонок — без кнопки перезвонить', () => {
    draw({ message: msg({ kind: 'missed_call', content: '', senderId: 'u1', sender: me }) })
    expect(screen.getByText('Вы звонили — не дозвонились')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Перезвонить' })).toBeNull()
  })

  it('в режиме выбора клик по строке зовёт onRowClick, клик по времени — onToggleSelect и не всплывает', () => {
    const { props, container } = draw({ selectMode: true, selected: true })
    const row = container.querySelector('.ms-row')!
    expect(row.classList.contains('selecting')).toBe(true)
    expect(row.classList.contains('selected')).toBe(true)

    fireEvent.click(container.querySelector('.ms-bubble')!)
    expect(props.onRowClick).toHaveBeenCalledWith(props.message)

    fireEvent.click(container.querySelector('.ms-time-select')!)
    expect(props.onToggleSelect).toHaveBeenCalledWith('m1')
    expect(props.onRowClick).toHaveBeenCalledTimes(1)
  })

  it('удаляемая строка не реагирует кликами на выбор', () => {
    const { props, container } = draw({ selectMode: true, isDeleting: true })
    fireEvent.click(container.querySelector('.ms-bubble')!)
    fireEvent.click(container.querySelector('.ms-time-select')!)
    expect(props.onRowClick).not.toHaveBeenCalled()
    expect(props.onToggleSelect).not.toHaveBeenCalled()
  })

  it('приглашение показывает карточку с кодом, вложение — представление, подпись копирования кликабельна', () => {
    const { props, container } = draw({
      copyLabel: 'Копировать ссылку',
      message: msg({
        content: 'Заходи в клуб: https://example.com/#/join/AbCd1234',
        attachmentUrl: '/uploads/photo.png',
        attachmentName: 'фото.png',
        attachmentType: 'image/png'
      })
    })
    expect(screen.getByTestId('invite-card').textContent).toBe('AbCd1234')
    expect(screen.getByTestId('attachment').textContent).toBe('фото.png')
    expect(container.querySelector('.ms-bubble')?.classList.contains('slim')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /Копировать ссылку/ }))
    expect(props.onCopyAction).toHaveBeenCalledTimes(1)
  })

  it('поисковый запрос подсвечивает совпадение в исходном тексте', () => {
    const { container } = draw({ searchQuery: 'привет', message: msg({ content: 'Привет, мир' }) })
    expect(container.querySelector('mark.ms-hl')?.textContent).toBe('Привет')
  })

  it('удалённое сообщение показывает заглушку без кнопки действий', () => {
    draw({ message: msg({ content: '', deletedAt: '2026-12-09T10:16:00.000Z' }) })
    expect(screen.getByText('Сообщение удалено')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })
})

// @vitest-environment jsdom
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import GroupDmMessageRow from './GroupDmMessageRow'
import { formatTime } from '../../lib/format'
import { downloadFile } from '../../lib/download'
import type { GroupDmMessage, PersonUser } from '../../app/AppData'

// Профиль, текст с переводом и вложения-плееры — не предмет этого теста:
// проверяем проводку строки (колбэки, классы пузыря, подвал), поэтому
// подменяем их заглушками. MessageReactions оставляем настоящим.
vi.mock('../ui/UserProfile', () => ({
  ProfileAvatar: ({ user, online }: { user?: PersonUser; online?: boolean }) => (
    <span data-testid="avatar" data-online={String(Boolean(online))}>
      {user?.displayName || user?.username}
    </span>
  ),
  ProfileName: ({ user, className }: { user?: PersonUser; className?: string }) => (
    <span className={className}>{user?.displayName || user?.username}</span>
  ),
}))
vi.mock('./MessageText', () => ({
  default: ({ text, render }: { text: string; render: (value: string) => ReactNode }) => <span>{render(text)}</span>
}))
vi.mock('../VoiceMessage', () => ({
  default: () => <div data-testid="voice" />,
}))
vi.mock('../ui/ChatImage', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}))
vi.mock('../../lib/net/api', () => ({
  fileUrl: (url: string) => `https://cdn.test${url}`,
}))
vi.mock('../../lib/download', () => ({
  downloadFile: vi.fn(),
}))

afterEach(cleanup)

const me: PersonUser = { id: 'u1', username: 'me' }
const peer: PersonUser = { id: 'u2', username: 'bob', displayName: 'Боб', avatarUrl: null }

function msg(overrides: Partial<GroupDmMessage> = {}): GroupDmMessage {
  return {
    id: 'm1',
    groupId: 'g1',
    content: 'Привет группе',
    senderId: 'u2',
    sender: peer,
    createdAt: '2026-12-09T10:15:00.000Z',
    ...overrides,
  }
}

function draw(overrides: Partial<Parameters<typeof GroupDmMessageRow>[0]> = {}) {
  const props = {
    message: msg(),
    meId: 'u1',
    senderOnline: true,
    membersMap: new Map(),
    nameOf: (u: { username: string; displayName?: string | null }) => u.displayName || u.username,
    token: 'test-token',
    copyLabel: null,
    onCopyAction: vi.fn(),
    onShowCopyAction: vi.fn(),
    onOpenMenu: vi.fn(),
    onReplyDoubleClick: vi.fn(),
    onOpenMenuFromButton: vi.fn(),
    onToggleReaction: vi.fn(),
    onScrollToMessage: vi.fn(),
    ...overrides,
  }
  const view = render(<GroupDmMessageRow {...props} />)
  return { props, container: view.container }
}

describe('GroupDmMessageRow', () => {
  it('рисует чужое сообщение с автором и аватаром; клики по пузырю уходят в страницу с самим сообщением', () => {
    const { props, container } = draw()
    const message = props.message

    expect(screen.getByText('Привет группе')).toBeTruthy()
    expect(container.querySelector('.gdm-author')?.textContent).toBe('Боб')
    expect(screen.getByTestId('avatar').getAttribute('data-online')).toBe('true')
    expect(container.querySelector('.gdm-time')?.textContent).toBe(formatTime(message.createdAt))
    expect(container.querySelector('.gdm-row')?.getAttribute('data-group-mid')).toBe('m1')

    const bubble = container.querySelector('.gdm-bubble')!
    fireEvent.click(bubble)
    expect(props.onOpenMenu).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.mouseUp(bubble)
    expect(props.onShowCopyAction).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.doubleClick(bubble)
    expect(props.onReplyDoubleClick).toHaveBeenCalledWith(expect.anything(), message)

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    expect(props.onOpenMenuFromButton).toHaveBeenCalledWith(expect.anything(), message)
  })

  it('своё сообщение: строка own, без автора и аватара', () => {
    const { container } = draw({ message: msg({ senderId: 'u1', sender: me }) })
    expect(container.querySelector('.gdm-row')?.classList.contains('own')).toBe(true)
    expect(screen.queryByTestId('avatar')).toBeNull()
    expect(screen.getByRole('button', { name: 'Действия сообщения' })).toBeTruthy()
  })

  it('своё sending/error: без кнопки действий, время на месте', () => {
    const sending = draw({ message: msg({ senderId: 'u1', sender: me, delivery: 'sending' }) })
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
    expect(sending.container.querySelector('.gdm-time')).toBeTruthy()
    cleanup()

    draw({ message: msg({ senderId: 'u1', sender: me, delivery: 'error' }) })
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('цитата ответа, реакции, «изменено» и закрепление', () => {
    const { props, container } = draw({
      message: msg({
        content: 'Согласен',
        editedAt: '2026-12-09T10:20:00.000Z',
        pinned: true,
        replyTo: { id: 'm0', content: 'исходное сообщение', senderId: 'u2', sender: peer },
        reactions: [{ emoji: '👍', count: 1, mine: false }],
      }),
    })

    expect(container.querySelector('.gdm-row')?.classList.contains('pinned')).toBe(true)
    fireEvent.click(screen.getByText('исходное сообщение'))
    expect(props.onScrollToMessage).toHaveBeenCalledWith('m0')

    fireEvent.click(screen.getByTitle('Добавить реакцию'))
    expect(props.onToggleReaction).toHaveBeenCalledWith(props.message, '👍')

    expect(screen.getByText('изменено')).toBeTruthy()
    expect(screen.getByTitle('Закреплено')).toBeTruthy()
  })

  it('удалённое сообщение показывает заглушку в удалённом пузыре без кнопки действий', () => {
    const { container } = draw({ message: msg({ content: '', deletedAt: '2026-12-09T10:16:00.000Z' }) })
    expect(screen.getByText('Сообщение удалено')).toBeTruthy()
    expect(container.querySelector('.gdm-bubble')?.classList.contains('deleted')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Действия сообщения' })).toBeNull()
  })

  it('картинка — ChatImage в пузыре-обводке, голосовое — плеер, файл — ссылка скачивания без меню пузыря', () => {
    const image = draw({
      message: msg({ content: '', attachmentUrl: '/uploads/photo.jpg', attachmentName: 'photo.jpg', attachmentType: 'image/jpeg' }),
    })
    expect(image.container.querySelector('.gdm-bubble')?.classList.contains('slim')).toBe(true)
    expect((screen.getByAltText('photo.jpg') as HTMLImageElement).src).toContain('https://cdn.test/uploads/photo.jpg')
    cleanup()

    const voice = draw({
      message: msg({ content: '', attachmentUrl: '/uploads/voice.webm', attachmentName: 'Голосовое сообщение.webm', attachmentType: 'audio/webm' }),
    })
    expect(screen.getByTestId('voice')).toBeTruthy()
    expect(voice.container.querySelector('.gdm-bubble')?.classList.contains('slim')).toBe(false)
    cleanup()

    const file = draw({
      message: msg({ content: '', attachmentUrl: '/uploads/plan.pdf', attachmentName: 'план.pdf', attachmentType: 'application/pdf' }),
      onOpenMenu: vi.fn(),
    })
    fireEvent.click(screen.getByText('план.pdf'))
    expect(downloadFile).toHaveBeenCalledWith('https://cdn.test/uploads/plan.pdf', 'план.pdf')
    expect(file.props.onOpenMenu).not.toHaveBeenCalled()
  })

  it('гифка без текста — пузырь media-only', () => {
    const { container } = draw({ message: msg({ content: 'https://example.com/cat.gif' }) })
    expect(container.querySelector('.gdm-bubble')?.classList.contains('media-only')).toBe(true)
  })

  it('подпись копирования кликабельна и уходит в onCopyAction', () => {
    const { props } = draw({ copyLabel: 'Копировать ссылку' })
    fireEvent.click(screen.getByRole('button', { name: /Копировать ссылку/ }))
    expect(props.onCopyAction).toHaveBeenCalledTimes(1)
  })
})

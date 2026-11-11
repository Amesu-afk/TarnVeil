// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import MessageReactions from './MessageReactions'
import type { DMReactionSummary } from '../../app/AppData'

vi.mock('../../lib/net/api', () => ({
  fileUrl: (url: string) => `https://cdn.test${url}`,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const now = new Date().toISOString()

const reactions: DMReactionSummary[] = [
  {
    emoji: '❤️',
    count: 2,
    mine: true,
    reactors: [
      { id: 'a', username: 'vanya', displayName: 'Ваня', avatarUrl: '/uploads/a.png', createdAt: now },
      { id: 'b', username: 'wife', displayName: 'Любимая Жена', avatarUrl: null, createdAt: now },
    ],
  },
]

describe('плашка реакций', () => {
  it('показывает аватарки реакторов вместо цифры', () => {
    const { container } = render(<MessageReactions reactions={reactions} onToggle={vi.fn()} />)

    expect(container.querySelectorAll('.ms-reaction-person')).toHaveLength(2)
    expect(container.querySelector('.ms-reaction b')).toBeNull()
    const img = container.querySelector('.ms-reaction-person .ui-avatar img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('https://cdn.test/uploads/a.png')
  })

  it('без списка реакторов откатывается к числу — старые ответы не теряются', () => {
    const { container } = render(
      <MessageReactions reactions={[{ emoji: '👍', count: 3, mine: false }]} onToggle={vi.fn()} />
    )
    expect(container.querySelector('.ms-reaction b')?.textContent).toBe('3')
  })

  it('по клику переключает реакцию', () => {
    const onToggle = vi.fn()
    render(<MessageReactions reactions={reactions} onToggle={onToggle} />)
    fireEvent.click(screen.getByTitle('Убрать реакцию'))
    expect(onToggle).toHaveBeenCalledWith('❤️')
  })

  it('по правой кнопке показывает, кто поставил и когда', () => {
    render(<MessageReactions reactions={reactions} onToggle={vi.fn()} />)

    fireEvent.contextMenu(screen.getByTitle('Убрать реакцию'), { clientX: 120, clientY: 80 })

    expect(screen.getByRole('dialog', { name: 'Кто поставил реакцию' })).toBeTruthy()
    expect(screen.getByText('Ваня')).toBeTruthy()
    expect(screen.getByText('Любимая Жена')).toBeTruthy()
    expect(screen.getAllByText('сегодня в', { exact: false })).toHaveLength(2)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Кто поставил реакцию' })).toBeNull()
  })

  it('ставит новых реакторов справа, даже если сервер прислал их в обратном порядке', () => {
    const unsorted: DMReactionSummary[] = [
      {
        emoji: '🔥',
        count: 2,
        mine: false,
        reactors: [
          { id: 'new', username: 'new', displayName: 'Новый', createdAt: '2026-11-11T15:00:00.000Z' },
          { id: 'old', username: 'old', displayName: 'Старый', createdAt: '2026-11-11T14:00:00.000Z' },
        ],
      },
    ]
    const { container } = render(<MessageReactions reactions={unsorted} onToggle={vi.fn()} />)

    const people = [...container.querySelectorAll<HTMLElement>('.ms-reaction-person')]
    expect(people.map((el) => el.dataset.reactorId)).toEqual(['old', 'new'])
    // Первый реактор поверх, второй — сзади справа.
    expect(people.map((el) => el.style.zIndex)).toEqual(['2', '1'])
  })

  it('не считает больше трёх аватарок в плашке, но в окне показывает всех', () => {
    const many: DMReactionSummary[] = [
      {
        emoji: '🔥',
        count: 5,
        mine: false,
        reactors: ['a', 'b', 'c', 'd', 'e'].map((id) => ({
          id,
          username: `user-${id}`,
          displayName: `Гость ${id.toUpperCase()}`,
          avatarUrl: null,
          createdAt: now,
        })),
      },
    ]
    const { container } = render(<MessageReactions reactions={many} onToggle={vi.fn()} />)

    expect(container.querySelectorAll('.ms-reaction-person')).toHaveLength(3)
    fireEvent.contextMenu(container.querySelector('.ms-reaction') as HTMLElement, {
      clientX: 20,
      clientY: 20,
    })
    expect(screen.getByText('Гость D')).toBeTruthy()
    expect(screen.getByText('Гость E')).toBeTruthy()
  })
})

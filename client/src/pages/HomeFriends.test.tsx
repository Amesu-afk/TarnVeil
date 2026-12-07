// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonUser } from '../app/AppData'
import HomeFriends from './HomeFriends'

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), startCall: vi.fn(), lastSeen: vi.fn() }))
const alice: PersonUser = { id: 'alice', username: 'alice', displayName: 'Алиса' }
const boris: PersonUser = { id: 'boris', username: 'boris', displayName: 'Борис', lastSeenAt: '2026-10-12T12:00:00Z' }
const data = {
  friends: [alice, boris] as PersonUser[],
  favorites: new Set<string>(),
  online: new Set<string>(),
  unreadDms: {} as Record<string, number>,
  dataReady: true,
  nameOf: (user: PersonUser) => user.displayName || user.username,
  statusOf: (_id: string): string | null => null,
}

vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('../app/AppData', () => ({ useAppData: () => data, useLastSeenLabel: () => mocks.lastSeen }))
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => ({ startCall: mocks.startCall }) }))
vi.mock('../components/ui/Avatar', () => ({ default: ({ name, online }: { name: string; online?: boolean }) => <span aria-hidden="true" data-online={online}>{name.slice(0, 1)}</span> }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.lastSeen.mockReturnValue('Был вчера')
  data.friends = [alice, boris]
  data.favorites = new Set()
  data.online = new Set()
  data.unreadDms = {}
  data.dataReady = true
  data.statusOf = () => null
})
afterEach(cleanup)

describe('быстрый список друзей на главной', () => {
  it('показывает онлайн-друзей первыми, учитывает закрепления и не меняет общий список', () => {
    const vera = { id: 'vera', username: 'vera', displayName: 'Вера' }
    const gleb = { id: 'gleb', username: 'gleb', displayName: 'Глеб' }
    data.friends = [alice, boris, vera, gleb]
    data.online = new Set(['boris', 'vera'])
    data.favorites = new Set(['alice', 'vera'])
    render(<HomeFriends onAddFriend={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /^Написать:/ }).map((button) => button.getAttribute('aria-label'))).toEqual([
      'Написать: Вера', 'Написать: Борис', 'Написать: Алиса', 'Написать: Глеб',
    ])
    expect(data.friends.map((friend) => friend.id)).toEqual(['alice', 'boris', 'vera', 'gleb'])
  })

  it('открывает диалог по строке и звонит отдельной кнопкой без перехода в диалог', () => {
    data.online = new Set(['alice'])
    render(<HomeFriends onAddFriend={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Позвонить: Алиса' }))
    expect(mocks.startCall).toHaveBeenCalledExactlyOnceWith(alice)
    expect(mocks.navigate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Написать: Алиса' }))
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/messages/alice')
    fireEvent.click(screen.getByRole('button', { name: 'Позвонить: Борис' }))
    expect(mocks.startCall).toHaveBeenLastCalledWith(boris)
    expect(mocks.navigate).toHaveBeenCalledOnce()
  })

  it('показывает собственный статус, непрочитанные и последнее посещение', () => {
    data.online = new Set(['alice'])
    data.statusOf = (id) => id === 'alice' ? 'Пишу код' : null
    data.unreadDms = { alice: 120 }
    render(<HomeFriends onAddFriend={vi.fn()} />)
    const row = screen.getByRole('button', { name: 'Написать: Алиса' })
    expect(within(row).getByText('99+')).toBeTruthy()
    expect(within(row).getByText('Пишу код').hasAttribute('data-i18n-skip')).toBe(true)
    expect(within(row).getByText('Алиса').hasAttribute('data-i18n-skip')).toBe(true)
    expect(screen.getByText('Был вчера')).toBeTruthy()
    expect(mocks.lastSeen).toHaveBeenCalledWith('boris', boris.lastSeenAt)
  })

  it('обновляет порядок и presence при изменении онлайна, сохраняя звонки всем друзьям', () => {
    const view = render(<HomeFriends onAddFriend={vi.fn()} />)
    data.online = new Set(['boris'])
    view.rerender(<HomeFriends onAddFriend={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /^Написать:/ })[0].getAttribute('aria-label')).toBe('Написать: Борис')
    expect(screen.getByText('В сети')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Позвонить: Борис' })).toBeTruthy()
    data.online = new Set()
    view.rerender(<HomeFriends onAddFriend={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /^Позвонить:/ })).toHaveLength(2)
  })

  it('различает загрузку и пустой список, открывает добавление друга', () => {
    data.friends = []
    data.dataReady = false
    const onAddFriend = vi.fn()
    const view = render(<HomeFriends onAddFriend={onAddFriend} />)
    expect(screen.getByRole('status').getAttribute('aria-label')).toBe('Загрузка друзей')
    expect(screen.queryByText('Друзей пока нет')).toBeNull()
    data.dataReady = true
    view.rerender(<HomeFriends onAddFriend={onAddFriend} />)
    expect(screen.getByText('Друзей пока нет')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Добавить друга' })[0])
    expect(onAddFriend).toHaveBeenCalledOnce()
  })

  it('ограничивает быстрый список и даёт перейти ко всем друзьям', () => {
    data.friends = Array.from({ length: 12 }, (_, index) => ({ id: String(index), username: 'friend' + index }))
    render(<HomeFriends onAddFriend={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /^Написать:/ })).toHaveLength(8)
    expect(screen.getByRole('heading', { name: 'Друзья 12' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Все друзья ›' }))
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/friends')
  })
})

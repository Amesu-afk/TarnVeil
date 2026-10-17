// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import FriendsPage from './FriendsPage'

const mocks = vi.hoisted(() => ({ navigate: vi.fn(), startCall: vi.fn(), toggleFavorite: vi.fn() }))
const friends = [
  { id: 'alice', username: 'alice', displayName: 'Алиса', avatarUrl: null },
  { id: 'bob', username: 'bob', displayName: 'Борис', avatarUrl: null },
]
vi.mock('react-router-dom', async original => ({ ...(await original<typeof import('react-router-dom')>()), useNavigate: () => mocks.navigate }))
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }))
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => ({ startCall: mocks.startCall }) }))
vi.mock('../app/AppData', () => ({
  useAppData: () => ({ friends, incoming: [], outgoing: [], favorites: new Set(['bob']), online: new Set(['alice']), nameOf: (f: typeof friends[number]) => f.displayName, statusOf: () => null, toggleFavorite: mocks.toggleFavorite }),
  useLastSeenLabel: () => () => 'был(а) недавно',
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })
const draw = () => render(<MemoryRouter><FriendsPage /></MemoryRouter>)

describe('сетка друзей на десктопе', () => {
  it('сохраняет поиск и фильтры всех, онлайн и закреплённых друзей', () => {
    draw()
    expect(within(screen.getByRole('list', { name: 'Все друзья' })).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /^В сети/ }))
    expect(within(screen.getByRole('list', { name: 'В сети' })).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /^Закреплённые/ }))
    expect(within(screen.getByRole('list', { name: 'Закреплённые' })).getByRole('button', { name: 'Открыть профиль Борис' })).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Найти друзей'), { target: { value: 'Алиса' } })
    expect(screen.getByText('Никого не нашлось')).toBeTruthy()
  })

  it('отправляет в нужный диалог и вызывает выбранного друга', () => {
    draw()
    const list = within(screen.getByRole('list', { name: 'Все друзья' }))
    fireEvent.click(list.getByRole('button', { name: 'Написать Алиса' }))
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/messages/alice')
    fireEvent.click(list.getByRole('button', { name: 'Позвонить Борис' }))
    expect(mocks.startCall).toHaveBeenCalledExactlyOnceWith(friends[1])
  })

  it('открывает одно меню при повторении онлайн-друга и возвращает фокус по Escape', () => {
    draw()
    const list = screen.getByRole('list', { name: 'Все друзья' })
    const trigger = within(list).getByRole('button', { name: 'Ещё действия с Алиса' })
    fireEvent.click(trigger)
    const menu = screen.getByRole('menu', { name: 'Действия с Алиса' })
    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(list.contains(menu)).toBe(false)
    expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: 'Открыть профиль' }))
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Закрепить' }))
    expect(mocks.toggleFavorite).toHaveBeenCalledExactlyOnceWith('alice')
  })
})

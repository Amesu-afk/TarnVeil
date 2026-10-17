// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import type { Community, PersonUser } from '../../app/AppData'
import Overview from './Overview'

const state = vi.hoisted(() => ({ openUserProfile: vi.fn() }))
const members: PersonUser[] = Array.from({ length: 10 }, (_, index) => ({
  id: `member-${index}`, username: `User${index}`, displayName: `Участник ${index}`,
  role: index === 1 ? 'owner' : 'member',
}))
const community: Community = { id: 'group', name: 'Сообщество', ownerId: members[0].id, members, channels: [] }
const data = { online: new Set([members[0].id, members[1].id]), nameOf: (member: PersonUser) => member.displayName || member.username }
vi.mock('../../app/AppContext', () => ({ useAppCtx: () => ({ token: 'test' }) }))
vi.mock('../../app/AppData', () => ({ useAppData: () => data }))
vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => true,
  useMobileActionsHost: () => document.getElementById('community-mobile-actions'),
}))
vi.mock('../../components/ui/UserProfile', () => ({ useUserProfile: () => ({ openUserProfile: state.openUserProfile }) }))
vi.mock('../../lib/net/api', () => ({
  api: { listDiscussions: () => Promise.resolve({ discussions: [] }) }, fileUrl: (value: string) => value,
}))

function view(group = community) {
  return <MemoryRouter initialEntries={['/communities/group']}><Routes>
    <Route path="/communities/:id" element={<Outlet context={group} />}><Route index element={<Overview />} /></Route>
  </Routes></MemoryRouter>
}

beforeEach(() => {
  state.openUserProfile.mockClear()
  const host = document.createElement('div')
  host.id = 'community-mobile-actions'
  document.body.append(host)
})
afterEach(() => { cleanup(); document.getElementById('community-mobile-actions')?.remove() })

describe('участники в панели обзора сообщества', () => {
  it('открывает всех участников из блока онлайна и из кнопки панели, сохраняя открытие профиля', async () => {
    const { container } = render(view())
    const main = within(screen.getByRole('main'))
    expect(await main.findByRole('heading', { name: 'Сейчас в сети — 2' })).toBeTruthy()
    expect(main.queryByRole('heading', { name: /^Участники/ })).toBeNull()
    expect(main.queryByText(members[9].displayName!)).toBeNull()
    fireEvent.click(main.getByRole('button', { name: 'Все участники ›' }))

    const drawer = within(container.querySelector('.cmu-right-drawer') as HTMLElement)
    expect(drawer.getByRole('heading', { name: 'Участники 10' })).toBeTruthy()
    members.forEach(member => expect(drawer.getByTitle(data.nameOf(member))).toBeTruthy())
    expect(drawer.queryByText('О сообществе')).toBeNull()
    fireEvent.click(drawer.getByTitle(data.nameOf(members[9])))
    expect(state.openUserProfile).toHaveBeenCalledWith(members[9])
    fireEvent.click(drawer.getByRole('button', { name: 'Закрыть' }))
    expect(container.querySelector('.cmu-right-drawer')).toBeNull()

    fireEvent.click(within(document.getElementById('community-mobile-actions')!).getByRole('button', { name: 'Показать панель' }))
    expect(container.querySelector('.cmu-right-drawer')).toBeTruthy()
  })

  it('показывает корону по текущему владельцу, в том числе если он не в сети', async () => {
    const { container, rerender } = render(view())
    const main = within(screen.getByRole('main'))
    await main.findByRole('heading', { name: 'Сейчас в сети — 2' })
    expect(within(main.getByTitle(data.nameOf(members[0]))).getByRole('img', { name: 'Владелец' })).toBeTruthy()
    expect(within(main.getByTitle(data.nameOf(members[1]))).queryByRole('img', { name: 'Владелец' })).toBeNull()

    rerender(view({ ...community, ownerId: members[9].id }))
    expect(main.queryByRole('img', { name: 'Владелец' })).toBeNull()
    fireEvent.click(main.getByRole('button', { name: 'Все участники ›' }))
    const drawer = within(container.querySelector('.cmu-right-drawer') as HTMLElement)
    expect(drawer.getAllByRole('img', { name: 'Владелец' })).toHaveLength(1)
    expect(within(drawer.getByTitle(data.nameOf(members[9]))).getByRole('img', { name: 'Владелец' })).toBeTruthy()
  })
})

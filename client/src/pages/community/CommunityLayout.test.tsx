// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { Community } from '../../app/AppData'
import CommunityLayout from './CommunityLayout'

const data = {
  servers: [
    { id: 'first', name: 'Первое сообщество', ownerId: 'me', channels: [], members: [{ id: 'me', username: 'me', role: 'owner' }] },
    { id: 'second', name: 'Другое сообщество', ownerId: 'me', channels: [], members: [{ id: 'me', username: 'me', role: 'owner' }] },
  ] as Community[],
  favorites: new Set<string>(), unreadByServer: {}, voiceState: {}, dataReady: true, reloadServers: vi.fn(),
}
vi.mock('../../app/AppContext', () => ({ useAppCtx: () => ({ token: 'test', user: { id: 'me', username: 'me' } }) }))
vi.mock('../../app/AppData', () => ({ useAppData: () => data }))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))
vi.mock('../../components/ui/Avatar', () => ({ default: () => <span /> }))
vi.mock('../../shell/CreateFlows', () => ({ default: ({ flow }: { flow: string | null }) => flow ? <div role="dialog">Вступление</div> : null }))

function Destination() { const location = useLocation(); return <div>{location.pathname + location.search}</div> }
function open() {
  render(<MemoryRouter initialEntries={['/communities/first/audit']}><Routes>
    <Route path="/communities" element={<Destination />} />
    <Route path="/communities/:id" element={<CommunityLayout />}><Route path="audit" element={<h1>Журнал</h1>} /></Route>
  </Routes></MemoryRouter>)
}
afterEach(cleanup)

describe('общая оболочка внутренних экранов сообщества', () => {
  it('показывает общий список вместо меню разделов и позволяет переключить сообщество', async () => {
    open()
    expect(screen.getByRole('heading', { name: 'Журнал' })).toBeTruthy()
    expect(document.querySelector('.cmu-sections')).toBeNull()
    expect(document.querySelector('.cmu-srv')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Обзор' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Выбрать сообщество Первое сообщество' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество Другое сообщество' }))
    expect(await screen.findByText('/communities?community=second')).toBeTruthy()
  })
  it('фильтрует общий список, сохраняя открытый внутренний экран', () => {
    open()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Найти сообщество' }), { target: { value: 'Другое' } })
    expect(screen.queryByRole('button', { name: 'Выбрать сообщество Первое сообщество' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Выбрать сообщество Другое сообщество' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Журнал' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Вступить по коду или ссылке' }))
    expect(screen.getByRole('dialog')).toHaveProperty('textContent', 'Вступление')
  })
})

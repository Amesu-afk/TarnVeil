// @vitest-environment jsdom
import { Suspense } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import CommunityRouteLayout from './CommunityRouteLayout'

const state = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => state.mobile }))
vi.mock('./CommunityLayout', () => ({ default: () => <div>Оболочка раздела<Outlet /></div> }))
function Destination() { const location = useLocation(); return <div>{location.pathname + location.search}</div> }
function open(path: string) {
  return render(<MemoryRouter initialEntries={[path]}><Suspense fallback="Загрузка"><Routes>
    <Route path="/communities" element={<Destination />} />
    <Route path="/communities/:id" element={<CommunityRouteLayout />}>
      <Route index element={<div>Старый обзор</div>} />
      <Route path="discussions" element={<div>Старый список</div>} />
      <Route path="discussions/:discussionId" element={<div>Сообщения темы</div>} />
    </Route>
  </Routes></Suspense></MemoryRouter>)
}
beforeEach(() => { state.mobile = false })
afterEach(cleanup)

describe('единый список обсуждений', () => {
  it('обычное открытие сообщества ведёт на основной экран с выбранным сообществом', async () => {
    open('/communities/second')
    expect(await screen.findByText('/communities?community=second')).toBeTruthy()
    expect(screen.queryByText('Старый обзор')).toBeNull()
  })
  it('открывает настройки поверх общего экрана по старой ссылке', async () => {
    open('/communities/second?settings=general')
    expect(await screen.findByText('/communities?community=second&settings=general')).toBeTruthy()
    expect(screen.queryByText('Старый обзор')).toBeNull()
  })
  it('перенаправляет старую ссылку сразу на нужное сообщество и его обсуждения', async () => {
    open('/communities/second/discussions')
    expect(await screen.findByText('/communities?community=second&section=discussions')).toBeTruthy()
    expect(screen.queryByText('Оболочка раздела')).toBeNull()
    expect(screen.queryByText('Старый список')).toBeNull()
  })
  it('открывает конкретную тему без промежуточного списка', async () => {
    open('/communities/second/discussions/topic')
    expect(await screen.findByText('Сообщения темы')).toBeTruthy()
    expect(screen.queryByText('Старый список')).toBeNull()
  })
  it('сохраняет мобильный список обсуждений', async () => {
    state.mobile = true
    open('/communities/second/discussions')
    expect(await screen.findByText('Старый список')).toBeTruthy()
  })
})

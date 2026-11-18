// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import TopNav from './TopNav'

// Значок непрочитанного на вкладке «Сообщения». До него о пришедшем сообщении на
// десктопе можно было узнать, только зайдя в раздел: в нижней навигации телефона
// значок был, в верхней панели — нет.

const unread: {
  dms: Record<string, number>
  secret: Record<string, number>
  groups: Record<string, number>
  servers: Record<string, number>
} = { dms: {}, secret: {}, groups: {}, servers: {} }

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ user: { id: 'me', username: 'me', displayName: null, avatarUrl: null }, onLogout: vi.fn() }),
}))
vi.mock('../app/AppData', () => ({
  useAppData: () => ({
    statusOf: () => '',
    setStatus: vi.fn(),
    nameOf: (u: { username: string }) => u.username,
    unreadDms: unread.dms,
    unreadSecretDms: unread.secret,
    unreadGroupDms: unread.groups,
    unreadByServer: unread.servers,
  }),
}))
vi.mock('../hooks/useQuickSearch', () => ({
  useQuickSearch: () => ({ peopleHits: [], convoHits: [], serverHits: [], contentHits: [], globalUsers: [], globalServers: [], hasHits: false }),
}))
// TopNav открывает карточку профиля из глобального поиска — провайдер снаружи не монтируем,
// хук подменяем пустой реализацией.
vi.mock('../components/ui/UserProfile', () => ({
  useUserProfile: () => ({ openUserProfile: vi.fn() }),
}))
vi.mock('./Notifications', () => ({ NotificationsList: () => null, useNotifCount: () => 0 }))
vi.mock('./CreateMenu', () => ({ default: () => null }))
vi.mock('./CreateFlows', () => ({ default: () => null }))
vi.mock('./ThemePicker', () => ({ default: () => null }))
vi.mock('./SettingsModal', () => ({ default: () => null }))
vi.mock('../components/GuestLogoutConfirm', () => ({ default: () => null }))
vi.mock('../lib/net/api', () => ({ fileUrl: (u: string) => u }))
// registerPlugin нужен импорт-цепочке UserProfile → VoiceProvider → useVoice (нативный
// звук звонка), который раньше в TopNav не попадал, а теперь профиль reachable.
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false }, registerPlugin: () => ({}) }))

function show(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TopNav />
    </MemoryRouter>
  )
}

const badge = () => document.querySelector('.topnav-nav a[href="/messages"] .nav-item-badge')
const communityBadge = () => document.querySelector('.topnav-nav a[href="/communities"] .nav-item-badge')

beforeEach(() => {
  // Панель спрашивает ширину окна ради длины плейсхолдера поиска; в jsdom API нет.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  })
})

afterEach(() => {
  unread.dms = {}
  unread.secret = {}
  unread.groups = {}
  unread.servers = {}
  cleanup()
})

describe('верхняя панель: значок непрочитанного', () => {
  it('из темы вкладка «Сообщества» возвращает на основной экран текущего сообщества', () => {
    show('/communities/current/discussions/topic')
    expect(screen.getByRole('link', { name: 'Сообщества' }).getAttribute('href')).toBe('/communities?community=current')
  })
  it('когда всё прочитано — значка нет', () => {
    show()
    expect(badge()).toBeNull()
  })

  it('личное сообщение зажигает значок', () => {
    unread.dms = { u1: 2 }
    show()
    expect(badge()?.textContent).toBe('2')
  })

  it('личные и групповые складываются: вкладка-то одна', () => {
    unread.dms = { u1: 2, u2: 1 }
    unread.groups = { g1: 3 }
    show()
    expect(badge()?.textContent).toBe('6')
  })

  it('трёхзначное не растягивает панель', () => {
    unread.dms = { u1: 245 }
    show()
    expect(badge()?.textContent).toBe('99+')
  })

  it('счётчик проговаривается для читалки с экрана', () => {
    unread.dms = { u1: 3 }
    show()
    expect(screen.getByLabelText('Сообщения: непрочитанных 3')).toBeTruthy()
  })

  it('значок висит только на своей вкладке, а не на каждой', () => {
    unread.dms = { u1: 1 }
    show()
    expect(document.querySelectorAll('.topnav-nav .nav-item-badge')).toHaveLength(1)
  })

  it('тумблер области поиска: по умолчанию «Глобально», клик переключает на «Свои»', () => {
    show()
    const toggle = screen.getByRole('button', { name: 'Область поиска: глобально' })
    expect(toggle.textContent).toContain('Глобально')
    fireEvent.click(toggle)
    const flipped = screen.getByRole('button', { name: 'Область поиска: свои' })
    expect(flipped.textContent).toContain('Свои')
    // И обратно
    fireEvent.click(flipped)
    expect(screen.getByRole('button', { name: 'Область поиска: глобально' }).textContent).toContain('Глобально')
  })

  it('новое в обсуждениях зажигает «Сообщества», а не «Сообщения»', () => {
    unread.servers = { s1: 4 }
    show()
    expect(communityBadge()?.textContent).toBe('4')
    expect(badge()).toBeNull()
  })

  it('два раздела считаются раздельно', () => {
    unread.dms = { u1: 1 }
    unread.servers = { s1: 2, s2: 3 }
    show()
    expect(badge()?.textContent).toBe('1')
    expect(communityBadge()?.textContent).toBe('5')
  })
})

// Логин в меню пользователя раскрывается по нажатию «Скопировать логин». Навбар не
// размонтируется вместе с меню, поэтому раскрытый логин переживал закрытие и встречал
// открытым следующего, кто заглянет в меню.
describe('логин в меню пользователя', () => {
  const openMenu = () => fireEvent.click(document.querySelector('.user-chip') as HTMLElement)
  const revealed = () => document.querySelector('.user-menu-login code')

  it('до нажатия логин скрыт, после — виден', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    show()
    openMenu()
    expect(revealed()).toBeNull()
    fireEvent.click(screen.getByLabelText('Скопировать логин'))
    await waitFor(() => expect(revealed()?.textContent).toBe('me'))
  })

  it('после закрытия меню логин снова скрыт', async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    show()
    openMenu()
    fireEvent.click(screen.getByLabelText('Скопировать логин'))
    await waitFor(() => expect(revealed()).not.toBeNull())

    openMenu() // закрыли
    openMenu() // открыли снова
    expect(revealed()).toBeNull()
    expect(screen.getByLabelText('Скопировать логин')).toBeTruthy()
  })
})

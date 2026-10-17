// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Community, PersonUser, VoiceStateMember } from '../app/AppData'
import type { CallVideo } from '../hooks/useVoice'
import CommunitiesPage from './CommunitiesPage'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  joinChannel: vi.fn(),
  leave: vi.fn(),
  toggleMute: vi.fn(),
  toggleDeafen: vi.fn(),
  toggleScreen: vi.fn(),
  screenOn: false,
  isConnected: true,
  videos: [] as CallVideo[],
  toggleFavorite: vi.fn(),
  listDiscussions: vi.fn(),
  createDiscussion: vi.fn(),
  createChannel: vi.fn(),
  updateServer: vi.fn(),
  reloadServers: vi.fn(),
  search: '',
  isMobile: false,
  voiceChannelId: null as string | null,
}))

const me: PersonUser = { id: 'me', username: 'me', displayName: 'Я' }
const alice: PersonUser = { id: 'alice', username: 'alice', displayName: 'Алиса', role: 'owner' }
const first: Community = {
  id: 'first', name: 'TestServer', description: 'Обсуждения и голос', ownerId: 'alice',
  channels: [{ id: 'general', name: 'Общее', type: 'text' }, { id: 'voice-public', name: 'Гостиная', type: 'voice' }],
  members: [me, alice],
}
const second: Community = {
  id: 'second', name: 'Libreco', ownerId: 'me',
  channels: [{ id: 'ideas', name: 'Идеи', type: 'text' }], members: [me],
}
const data = {
  servers: [first, second] as Community[],
  favorites: new Set<string>(),
  online: new Set<string>(),
  voiceState: {} as Record<string, VoiceStateMember[]>,
  unreadByServer: {} as Record<string, number>,
  unreadDiscussions: {} as Record<string, { serverId: string; title: string; count: number }>,
  dataReady: true,
  socket: null,
  nameOf: (user: PersonUser) => user.displayName || user.username,
  toggleFavorite: mocks.toggleFavorite,
  reloadServers: mocks.reloadServers,
}

vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate, useLocation: () => ({ search: mocks.search, pathname: '/communities' }), useParams: () => ({}) }))
vi.mock('../app/AppContext', () => ({ useAppCtx: () => ({ token: 'test-token', user: me }) }))
vi.mock('../app/AppData', () => ({ useAppData: () => data }))
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => ({ voiceChannelId: mocks.voiceChannelId, joinChannel: mocks.joinChannel, leave: mocks.leave, toggleMute: mocks.toggleMute, toggleDeafen: mocks.toggleDeafen, toggleScreen: mocks.toggleScreen, screenOn: mocks.screenOn, isConnected: mocks.isConnected, videos: mocks.videos, participants: [], muted: false, deafened: false, micError: null }) }))
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.isMobile }))
vi.mock('../i18n/LanguageProvider', () => ({ useLanguage: () => ({ language: 'ru' }) }))
vi.mock('../lib/net/api', () => ({ api: { listDiscussions: mocks.listDiscussions, createDiscussion: mocks.createDiscussion, createChannel: mocks.createChannel, updateServer: mocks.updateServer }, fileUrl: (value: string) => value }))
vi.mock('../components/ui/Avatar', () => ({ default: ({ name }: { name: string }) => <span aria-hidden="true">{name.slice(0, 1)}</span> }))
vi.mock('../components/ui/ExpandableAvatar', () => ({ default: ({ name }: { name: string }) => <span aria-hidden="true">{name.slice(0, 1)}</span> }))
vi.mock('../components/ui/UserProfile', () => ({
  ProfileAvatar: ({ user }: { user: PersonUser }) => <button type="button" aria-label={`Открыть профиль ${user.username}`} />,
  ProfileName: ({ user, className }: { user: PersonUser; className?: string }) => <button type="button" className={className}>{user.displayName || user.username}</button>,
}))
vi.mock('../components/ui/InviteModal', () => ({ default: () => <div>Приглашение</div> }))
vi.mock('../shell/CreateFlows', () => ({ default: ({ flow }: { flow: string | null }) => flow ? <div role="dialog">{flow}</div> : null }))
vi.mock('./mobile/MobileCommunities', () => ({ default: () => <div>Мобильные сообщества</div> }))

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  mocks.isMobile = false
  mocks.voiceChannelId = null
  mocks.screenOn = false
  mocks.isConnected = true
  mocks.videos = []
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn() } })
  mocks.search = ''
  mocks.listDiscussions.mockResolvedValue({ discussions: [] })
  mocks.createChannel.mockResolvedValue({ channel: { id: 'new-voice', name: 'Игровая', type: 'voice' } })
  mocks.updateServer.mockResolvedValue({})
  mocks.reloadServers.mockResolvedValue(undefined)
  data.servers = [first, second]
  data.favorites = new Set()
  data.online = new Set(['me', 'alice'])
  data.voiceState = {}
  data.unreadByServer = {}
  data.unreadDiscussions = {}
  data.dataReady = true
})
afterEach(cleanup)

describe('быстрый вход в сообщества', () => {
  it('показывает комнаты и один блок обсуждений, а поиск и фильтры переключают сообщество', async () => {
    data.unreadByServer = { first: 4 }
    render(<CommunitiesPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'TestServer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Войти в голосовую комнату Гостиная' })).toBeTruthy()
    expect(screen.getAllByRole('heading', { name: 'Текстовые каналы' })).toHaveLength(1)
    expect(screen.queryByRole('region', { name: 'Обсуждения' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Открыть сообщество' })).toBeNull()
    await screen.findByText('Текстовых каналов пока нет.')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Найти сообщество' }), { target: { value: 'Libre' } })
    expect(screen.getByRole('heading', { level: 1, name: 'Libreco' })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Найти сообщество' }), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /^Управляю/ }))
    expect(screen.queryByRole('button', { name: 'Выбрать сообщество TestServer' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Настройки сообщества' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Непрочитанное/ })).toBeNull()
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Фильтры сообществ' })).getByRole('button', { name: /^Все/ }))
    expect(screen.getByRole('heading', { level: 1, name: 'TestServer' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Настройки сообщества' })).toBeNull()
  })

  it('не переносит поздний ответ обсуждений из предыдущего сообщества', async () => {
    let resolveFirst: (value: { discussions: { id: string; title: string; pinned: boolean; posts: number; updatedAt: string }[] }) => void = () => {}
    const pending = new Promise((resolve) => { resolveFirst = resolve })
    mocks.listDiscussions.mockImplementation((id: string) => id === 'first' ? pending : Promise.resolve({ discussions: [{ id: 'new', title: 'Тема Libreco', pinned: false, posts: 1, updatedAt: '2026-10-13T06:00:00Z' }] }))
    render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество Libreco' }))
    await screen.findByText('Тема Libreco')
    await act(async () => { resolveFirst({ discussions: [{ id: 'old', title: 'Тема TestServer', pinned: false, posts: 1, updatedAt: '2026-10-13T06:00:00Z' }] }); await pending })
    expect(screen.queryByText('Тема TestServer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Тема Libreco/ }))
    expect(mocks.navigate).toHaveBeenLastCalledWith('/communities/second/discussions/new')
  })

  it('считает уникальных голосовых участников и не раскрывает presence из недоступной комнаты', async () => {
    data.voiceState = {
      'voice-public': [{ socketId: 'a1', userId: 'alice', username: 'alice', displayName: 'Алиса' }, { socketId: 'a2', userId: 'alice', username: 'alice', displayName: 'Алиса' }],
      'voice-private': [{ socketId: 'secret', userId: 'me', username: 'me', displayName: 'Я' }],
    }
    render(<CommunitiesPage />)
    expect(screen.getByText('1 участник в комнате')).toBeTruthy()
    expect(screen.getAllByText('В голосовом')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Войти в голосовую комнату Гостиная' }))
    expect(mocks.joinChannel).toHaveBeenCalledExactlyOnceWith('voice-public', 'Гостиная')
    expect(mocks.navigate).not.toHaveBeenCalled()
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('даёт управлять подключённой комнатой и выйти, оставаясь на текущем экране', async () => {
    mocks.voiceChannelId = 'voice-public'
    render(<CommunitiesPage />)
    expect(screen.getByText('Вы в этой комнате')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Выключить микрофон' }))
    fireEvent.click(screen.getByRole('button', { name: 'Заглушить звук' }))
    fireEvent.click(screen.getByRole('button', { name: 'Выйти из голосовой комнаты Гостиная' }))
    expect(mocks.toggleMute).toHaveBeenCalledOnce()
    expect(mocks.toggleDeafen).toHaveBeenCalledOnce()
    expect(mocks.leave).toHaveBeenCalledOnce()
    expect(mocks.joinChannel).not.toHaveBeenCalled()
    expect(mocks.navigate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Экран разговора' }))
    expect(mocks.navigate).toHaveBeenLastCalledWith('/communities/first/voice')
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('позволяет войти нажатием на название комнаты без перехода и не предлагает вход для уже подключённой комнаты', async () => {
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Присоединиться к комнате Гостиная' }))
    expect(mocks.joinChannel).toHaveBeenCalledExactlyOnceWith('voice-public', 'Гостиная')
    expect(mocks.navigate).not.toHaveBeenCalled()
    mocks.voiceChannelId = 'voice-public'
    view.rerender(<CommunitiesPage />)
    expect(screen.queryByRole('button', { name: 'Присоединиться к комнате Гостиная' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Управление голосом' })).toBeTruthy()
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('создаёт голосовую комнату на месте по одному названию, не дублирует запрос и не подключает автоматически', async () => {
    let finish: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => { finish = resolve })
    mocks.createChannel.mockReturnValue(pending)
    mocks.reloadServers.mockImplementation(async () => { data.servers = [{ ...first, channels: [...first.channels, { id: 'new-voice', name: 'Игровая', type: 'voice' }] }, second] })
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Создать комнату' }))
    const dialog = screen.getByRole('dialog', { name: 'Новая голосовая комната' })
    const input = within(dialog).getByRole('textbox', { name: 'Название' }) as HTMLInputElement
    expect(within(dialog).getAllByRole('textbox')).toHaveLength(1)
    expect(document.activeElement).toBe(input)
    expect(input.maxLength).toBe(80)
    expect((within(dialog).getByRole('button', { name: 'Создать комнату' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(input, { target: { value: '  Игровая  ' } })
    fireEvent.submit(input.closest('form')!)
    fireEvent.submit(input.closest('form')!)
    expect(mocks.createChannel).toHaveBeenCalledExactlyOnceWith('first', 'Игровая', 'test-token', 'voice')
    expect(input.disabled).toBe(true)
    await act(async () => { finish({ channel: { id: 'new-voice' } }); await pending })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mocks.reloadServers).toHaveBeenCalledOnce()
    view.rerender(<CommunitiesPage />)
    expect(screen.getByRole('button', { name: 'Войти в голосовую комнату Игровая' })).toBeTruthy()
    expect(mocks.joinChannel).not.toHaveBeenCalled()
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('сохраняет название голосовой комнаты при ошибке и позволяет повторить создание', async () => {
    mocks.createChannel.mockRejectedValueOnce(new Error('Сеть недоступна')).mockResolvedValue({ channel: { id: 'new-voice' } })
    render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Создать комнату' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Название'), { target: { value: 'Вечерняя' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Создать комнату' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Сеть недоступна')
    expect((within(dialog).getByLabelText('Название') as HTMLInputElement).value).toBe('Вечерняя')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Создать комнату' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mocks.createChannel).toHaveBeenCalledTimes(2)
    expect(mocks.joinChannel).not.toHaveBeenCalled()
  })

  it('создаёт первую комнату в пустом списке и игнорирует поздний ответ после смены сообщества', async () => {
    let finish: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => { finish = resolve })
    mocks.createChannel.mockReturnValue(pending)
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество Libreco' }))
    expect(screen.getByText('Голосовых комнат пока нет.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Создать комнату' }))
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Первая комната' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Создать комнату' }))
    mocks.search = '?community=first'
    view.rerender(<CommunitiesPage />)
    await screen.findByRole('heading', { name: 'TestServer' })
    await act(async () => { finish({ channel: { id: 'late' } }); await pending })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mocks.reloadServers).not.toHaveBeenCalled()
    expect(mocks.joinChannel).not.toHaveBeenCalled()
    expect(screen.queryByText('Первая комната')).toBeNull()
  })

  it('сворачивает блоки независимо, сохраняя заголовки, кнопки создания и фильтр текстовых каналов', async () => {
    render(<CommunitiesPage />)
    await screen.findByText('Текстовых каналов пока нет.')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Найти канал' }), { target: { value: 'мой фильтр' } })
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть голосовые комнаты' }))
    expect(screen.queryByRole('button', { name: 'Войти в голосовую комнату Гостиная' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Голосовые комнаты' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Создать комнату' })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'Найти канал' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть текстовые каналы' }))
    expect(screen.queryByRole('searchbox', { name: 'Найти канал' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Создать канал' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть голосовые комнаты' }))
    expect(screen.getByRole('button', { name: 'Войти в голосовую комнату Гостиная' })).toBeTruthy()
    expect(screen.queryByRole('searchbox', { name: 'Найти канал' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть текстовые каналы' }))
    expect((screen.getByRole('searchbox', { name: 'Найти канал' }) as HTMLInputElement).value).toBe('мой фильтр')
    expect(mocks.listDiscussions).toHaveBeenCalledOnce()
    expect(mocks.joinChannel).not.toHaveBeenCalled()
    expect(mocks.leave).not.toHaveBeenCalled()
  })

  it('запоминает сворачивание отдельно для пользователя, сообщества и типа каналов', async () => {
    localStorage.setItem('community-section:other:first:voice', 'collapsed')
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть голосовые комнаты' }))
    expect(localStorage.getItem('community-section:me:first:voice')).toBe('collapsed')
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество Libreco' }))
    expect(screen.getByRole('button', { name: 'Свернуть голосовые комнаты' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество TestServer' }))
    expect(screen.getByRole('button', { name: 'Развернуть голосовые комнаты' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Свернуть текстовые каналы' })).toBeTruthy()
    await screen.findByText('Текстовых каналов пока нет.')
    view.unmount()
    render(<CommunitiesPage />)
    expect(screen.getByRole('button', { name: 'Развернуть голосовые комнаты' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Свернуть текстовые каналы' })).toBeTruthy()
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('раскрывает свёрнутый блок перед созданием и раскрывает текстовые каналы по прямой ссылке', async () => {
    localStorage.setItem('community-section:me:first:voice', 'collapsed')
    localStorage.setItem('community-section:me:first:text', 'collapsed')
    mocks.search = '?community=first&section=discussions'
    render(<CommunitiesPage />)
    expect(screen.getByRole('button', { name: 'Развернуть голосовые комнаты' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Свернуть текстовые каналы' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Создать комнату' }))
    expect(screen.getByRole('button', { name: 'Свернуть голосовые комнаты' })).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Новая голосовая комната' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть текстовые каналы' }))
    fireEvent.click(screen.getByRole('button', { name: 'Создать канал' }))
    expect(screen.getByRole('button', { name: 'Свернуть текстовые каналы' })).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Новый текстовый канал' })).toBeTruthy()
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('при сворачивании голосовых закрывает просмотр стрима, сохраняя разговор без автоматического просмотра при раскрытии', async () => {
    const track = { attach: vi.fn((element?: HTMLMediaElement) => element || document.createElement('video')), detach: vi.fn((element?: HTMLMediaElement) => element || []) } as CallVideo['track']
    mocks.videos = [{ id: 'screen', identity: 'alice', source: 'screen', isLocal: false, track }]
    mocks.voiceChannelId = 'voice-public'
    render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Смотреть демонстрацию Алиса' }))
    await screen.findByRole('region', { name: 'Демонстрации экрана' })
    fireEvent.click(screen.getByRole('button', { name: 'Свернуть голосовые комнаты' }))
    expect(track.detach).toHaveBeenCalledOnce()
    expect(mocks.leave).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Развернуть голосовые комнаты' }))
    expect(screen.getByText('Вы в этой комнате')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Смотреть демонстрацию Алиса' }).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('region', { name: 'Демонстрации экрана' })).toBeNull()
    expect(track.attach).toHaveBeenCalledOnce()
    expect(mocks.joinChannel).not.toHaveBeenCalled()
  })

  it('использует общее избранное, сохраняет выбор при перестановке и восстанавливает его после открытия страницы', async () => {
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество Libreco' }))
    fireEvent.click(screen.getByRole('button', { name: 'Закрепить сообщество' }))
    expect(mocks.toggleFavorite).toHaveBeenCalledExactlyOnceWith('second')
    data.favorites = new Set(['second'])
    view.rerender(<CommunitiesPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Libreco' })).toBeTruthy()
    await waitFor(() => expect(localStorage.getItem('community-quick:me')).toBe('second'))
    view.unmount()
    render(<CommunitiesPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Libreco' })).toBeTruthy()
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('отличает первоначальную загрузку от пустого списка и использует существующие формы создания и вступления', () => {
    data.servers = []
    data.dataReady = false
    const view = render(<CommunitiesPage />)
    expect(screen.getByRole('status').textContent).toBe('Загрузка сообществ…')
    expect(screen.queryByText('Здесь будут ваши сообщества')).toBeNull()
    data.dataReady = true
    view.rerender(<CommunitiesPage />)
    expect(screen.getByRole('heading', { name: 'Здесь будут ваши сообщества' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Создать сообщество' }))
    expect(within(screen.getByRole('dialog')).getByText('community')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Вступить по коду' }))
    expect(within(screen.getByRole('dialog')).getByText('join')).toBeTruthy()
  })

  it('сообщает об ошибке обсуждений и позволяет повторить запрос', async () => {
    mocks.listDiscussions.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ discussions: [] })
    render(<CommunitiesPage />)
    await screen.findByText('Не удалось загрузить каналы.')
    fireEvent.click(screen.getByRole('button', { name: 'Попробовать снова' }))
    await screen.findByText('Текстовых каналов пока нет.')
    expect(mocks.listDiscussions).toHaveBeenCalledTimes(2)
  })

  it('показывает себя в комнате после входа, не дублирует presence и убирает после выхода', async () => {
    mocks.voiceChannelId = 'voice-public'
    const view = render(<CommunitiesPage />)
    const roster = () => screen.getByRole('group', { name: 'Участники голосовой комнаты Гостиная' })
    expect(within(roster()).getAllByText('Я')).toHaveLength(1)
    expect(within(roster()).getByText('Вы')).toBeTruthy()
    data.voiceState = { 'voice-public': [
      { socketId: 'm1', userId: 'me', username: 'me', displayName: 'Я' },
      { socketId: 'm2', userId: 'me', username: 'me', displayName: 'Я' },
      { socketId: 'a1', userId: 'alice', username: 'alice', displayName: 'Алиса' },
    ] }
    view.rerender(<CommunitiesPage />)
    expect(within(roster()).getAllByText('Я')).toHaveLength(1)
    expect(within(roster()).getByText('Алиса')).toBeTruthy()
    mocks.voiceChannelId = null
    data.voiceState = {}
    view.rerender(<CommunitiesPage />)
    expect(screen.queryByRole('group', { name: 'Участники голосовой комнаты Гостиная' })).toBeNull()
    await screen.findByText('Текстовых каналов пока нет.')
  })

  it('ищет и фильтрует все темы на месте, включая те, что ещё не показаны', async () => {
    mocks.listDiscussions.mockResolvedValue({ discussions: Array.from({ length: 12 }, (_, index) => ({ id: String(index), title: `Тема ${index}`, preview: `Запись ${index}`, tags: index === 11 ? ['редкий'] : ['обычный'], pinned: index === 10, posts: 1, updatedAt: '2026-10-13T06:00:00Z' })) })
    render(<CommunitiesPage />)
    await screen.findByRole('button', { name: /Тема 10/ })
    const topics = screen.getByRole('region', { name: 'Текстовые каналы' })
    expect(within(topics).getAllByRole('button', { name: /^Тема/ })).toHaveLength(8)
    fireEvent.click(within(topics).getByRole('button', { name: 'Показать ещё' }))
    expect(within(topics).getAllByRole('button', { name: /^Тема/ })).toHaveLength(12)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Найти канал' }), { target: { value: 'Запись 11' } })
    expect(within(topics).getAllByRole('button', { name: /^Тема/ })).toHaveLength(1)
    expect(within(topics).getByText('Тема 11')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Найти канал' }), { target: { value: '' } })
    fireEvent.click(within(topics).getByRole('button', { name: 'Закреплённые' }))
    expect(within(topics).getAllByRole('button', { name: /^Тема/ })).toHaveLength(1)
    expect(within(topics).getByText('Тема 10')).toBeTruthy()
    fireEvent.click(within(topics).getByRole('button', { name: 'Все' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Тег канала' }), { target: { value: 'редкий' } })
    expect(within(topics).getByText('Тема 11')).toBeTruthy()
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('создаёт тему из основного экрана и открывает сразу её сообщения', async () => {
    mocks.createDiscussion.mockResolvedValue({ id: 'new-topic' })
    render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Создать канал' }))
    expect(within(screen.getByRole('dialog')).getAllByRole('textbox')).toHaveLength(1)
    expect(screen.queryByLabelText('Первое сообщение')).toBeNull()
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: ' Новая тема ' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Создать канал' }))
    await waitFor(() => expect(mocks.createDiscussion).toHaveBeenCalledExactlyOnceWith('first', { title: 'Новая тема' }, 'test-token'))
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/communities/first/discussions/new-topic'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('при ошибке создания оставляет черновик и не переводит на другую страницу', async () => {
    mocks.createDiscussion.mockRejectedValue(new Error('Ошибка создания'))
    render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Создать канал' }))
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Черновик' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Создать канал' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Ошибка создания')
    expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('Черновик')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('не переводит в созданную тему, если пользователь закрыл форму до ответа', async () => {
    let resolve: (value: { id: string }) => void = () => {}
    const pending = new Promise<{ id: string }>((done) => { resolve = done })
    mocks.createDiscussion.mockReturnValue(pending)
    render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Создать канал' }))
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Тема' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Создать канал' }))
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    await act(async () => { resolve({ id: 'late' }); await pending })
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('выбирает сообщество из ссылки и не подменяет недоступное другим', async () => {
    mocks.search = '?community=second&section=discussions'
    const view = render(<CommunitiesPage />)
    expect(screen.getByRole('heading', { name: 'Libreco' })).toBeTruthy()
    await screen.findByText('Текстовых каналов пока нет.')
    mocks.search = '?community=missing&section=discussions'
    view.rerender(<CommunitiesPage />)
    expect(screen.getByRole('heading', { name: 'Сообщество не найдено' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'TestServer' })).toBeNull()
  })

  it('сохраняет штатный мобильный экран', () => {
    mocks.isMobile = true
    render(<CommunitiesPage />)
    expect(screen.getByText('Мобильные сообщества')).toBeTruthy()
    expect(mocks.listDiscussions).not.toHaveBeenCalled()
  })

  it('запускает и останавливает демонстрацию в подключённой комнате без перехода', () => {
    mocks.voiceChannelId = 'voice-public'
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Показать экран' }))
    expect(mocks.toggleScreen).toHaveBeenCalledOnce()
    expect(mocks.navigate).not.toHaveBeenCalled()
    mocks.screenOn = true
    mocks.isConnected = false
    view.rerender(<CommunitiesPage />)
    const stop = screen.getByRole('button', { name: 'Остановить демонстрацию' }) as HTMLButtonElement
    expect(stop.disabled).toBe(false)
    fireEvent.click(stop)
    expect(mocks.toggleScreen).toHaveBeenCalledTimes(2)
  })

  it('не запускает демонстрацию до подключения и без поддержки захвата экрана', () => {
    mocks.voiceChannelId = 'voice-public'
    mocks.isConnected = false
    const view = render(<CommunitiesPage />)
    expect((screen.getByRole('button', { name: 'Показать экран' }) as HTMLButtonElement).disabled).toBe(true)
    mocks.isConnected = true
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
    view.rerender(<CommunitiesPage />)
    expect((screen.getByRole('button', { name: 'Показать экран' }) as HTMLButtonElement).disabled).toBe(true)
    expect(mocks.toggleScreen).not.toHaveBeenCalled()
  })

  it('новый участник смотрит демонстрацию только по кнопке и может закрыть её без выхода из комнаты', async () => {
    const track = { attach: vi.fn((element?: HTMLMediaElement) => element || document.createElement('video')), detach: vi.fn((element?: HTMLMediaElement) => element || []) } as CallVideo['track']
    mocks.videos = [{ id: 'screen', identity: 'alice', source: 'screen', isLocal: false, track }]
    mocks.voiceChannelId = 'other-room'
    const view = render(<CommunitiesPage />)
    expect(screen.queryByRole('button', { name: 'Смотреть демонстрацию Алиса' })).toBeNull()
    mocks.voiceChannelId = 'voice-public'
    view.rerender(<CommunitiesPage />)
    const watch = screen.getByRole('button', { name: 'Смотреть демонстрацию Алиса' })
    expect(track.attach).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: 'Демонстрации экрана' })).toBeNull()
    fireEvent.click(watch)
    expect(await screen.findByRole('region', { name: 'Демонстрации экрана' })).toBeTruthy()
    expect(track.attach).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть просмотр' }))
    expect(screen.queryByRole('region', { name: 'Демонстрации экрана' })).toBeNull()
    expect(track.detach).toHaveBeenCalledOnce()
    expect(mocks.leave).not.toHaveBeenCalled()
    expect(screen.getByText('Вы в этой комнате')).toBeTruthy()
  })

  it('повторный вход в комнату и новый запуск той же демонстрации требуют нового выбора просмотра', async () => {
    const track = { attach: vi.fn((element?: HTMLMediaElement) => element || document.createElement('video')), detach: vi.fn((element?: HTMLMediaElement) => element || []) } as CallVideo['track']
    const video: CallVideo = { id: 'screen', identity: 'alice', source: 'screen', isLocal: false, track }
    mocks.videos = [video]
    mocks.voiceChannelId = 'voice-public'
    const view = render(<CommunitiesPage />)
    const watch = () => screen.getByRole('button', { name: 'Смотреть демонстрацию Алиса' })
    fireEvent.click(watch())
    await screen.findByRole('region', { name: 'Демонстрации экрана' })
    mocks.voiceChannelId = null
    view.rerender(<CommunitiesPage />)
    expect(screen.queryByRole('region', { name: 'Демонстрации экрана' })).toBeNull()
    expect(track.detach).toHaveBeenCalledOnce()
    mocks.voiceChannelId = 'voice-public'
    view.rerender(<CommunitiesPage />)
    expect(track.attach).toHaveBeenCalledOnce()
    fireEvent.click(watch())
    await screen.findByRole('region', { name: 'Демонстрации экрана' })
    mocks.videos = []
    view.rerender(<CommunitiesPage />)
    mocks.videos = [video]
    view.rerender(<CommunitiesPage />)
    expect(screen.queryByRole('region', { name: 'Демонстрации экрана' })).toBeNull()
    expect(track.attach).toHaveBeenCalledTimes(2)
    expect(watch().getAttribute('aria-pressed')).toBe('false')
  })

  it('после завершения выбранного стрима не переключает пользователя на другой', async () => {
    const makeVideo = (id: string): CallVideo => ({ id, identity: id, source: 'screen', isLocal: false, track: { attach: vi.fn((element?: HTMLMediaElement) => element || document.createElement('video')), detach: vi.fn((element?: HTMLMediaElement) => element || []) } as CallVideo['track'] })
    const aliceVideo = makeVideo('alice')
    const bobVideo = makeVideo('bob')
    mocks.voiceChannelId = 'voice-public'
    mocks.videos = [aliceVideo, bobVideo]
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Смотреть демонстрацию Алиса' }))
    await screen.findByRole('region', { name: 'Демонстрации экрана' })
    expect(bobVideo.track.attach).not.toHaveBeenCalled()
    mocks.videos = [bobVideo]
    view.rerender(<CommunitiesPage />)
    expect(screen.queryByRole('region', { name: 'Демонстрации экрана' })).toBeNull()
    expect(bobVideo.track.attach).not.toHaveBeenCalled()
  })

  it('открывает собственный предпросмотр по кнопке', async () => {
    const track = { attach: vi.fn((element?: HTMLMediaElement) => element || document.createElement('video')), detach: vi.fn((element?: HTMLMediaElement) => element || []) } as CallVideo['track']
    mocks.videos = [{ id: 'local:screen', identity: 'me', source: 'screen', isLocal: true, track }]
    mocks.voiceChannelId = 'voice-public'
    render(<CommunitiesPage />)
    expect(track.attach).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Открыть предпросмотр демонстрации' }))
    await screen.findByRole('region', { name: 'Демонстрации экрана' })
    expect(track.attach).toHaveBeenCalledOnce()
  })

  it('редактирует настройки поверх общего экрана и не сбрасывает черновик при обновлении данных', async () => {
    mocks.search = '?community=second'
    const view = render(<CommunitiesPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Настройки сообщества' }))
    await screen.findByRole('dialog', { name: 'Настройки сообщества' })
    fireEvent.change(screen.getByDisplayValue('Libreco'), { target: { value: 'Моё название' } })
    data.servers = [first, { ...second, description: 'Обновление с сервера' }]
    view.rerender(<CommunitiesPage />)
    expect(screen.getByDisplayValue('Моё название')).toBeTruthy()
    expect(document.querySelector('.cmu-sections')).toBeNull()
    expect(mocks.navigate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await waitFor(() => expect(mocks.updateServer).toHaveBeenCalledWith('second', expect.objectContaining({ name: 'Моё название' }), 'test-token'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mocks.reloadServers).toHaveBeenCalledOnce()
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('показывает журнал только управляющему сообществом', async () => {
    const view = render(<CommunitiesPage />)
    expect(screen.queryByRole('button', { name: 'Журнал сообщества' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать сообщество Libreco' }))
    fireEvent.click(screen.getByRole('button', { name: 'Журнал сообщества' }))
    expect(mocks.navigate).toHaveBeenLastCalledWith('/communities/second/audit')
    await screen.findByText('Текстовых каналов пока нет.')
    mocks.search = '?community=first&settings=general'
    view.rerender(<CommunitiesPage />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

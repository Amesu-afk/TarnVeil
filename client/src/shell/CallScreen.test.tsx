// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import CallScreen from './CallScreen'

let mobileLayout = false
let compactCallViewport = false
const platform = vi.hoisted(() => ({ mobileAudioPath: false }))

const mockUser = {
  id: 'user-1',
  username: 'alice',
  displayName: 'Алиса',
  avatarUrl: null,
  isAdmin: false,
}

const mockPeer = {
  id: 'user-2',
  username: 'bob',
  displayName: 'Боб',
  avatarUrl: null,
  lastSeenAt: null,
}

const mockVoice = {
  callPeer: mockPeer,
  callExpanded: true,
  callStatus: 'active',
  quality: 'excellent',
  isConnected: true,
  participants: [
    { identity: 'user-1', username: 'alice', name: 'Алиса', avatarUrl: null, isLocal: true, micMuted: false },
    { identity: 'user-2', username: 'bob', name: 'Боб', avatarUrl: null, isLocal: false, micMuted: false },
  ],
  muted: false,
  cameraOn: false,
  screenOn: false,
  deafened: false,
  micError: false,
  callStartedAt: Date.now() - 120_000,
  ping: 15,
  volumes: {},
  speaking: new Set<string>(),
  mutedUsers: new Set<string>(),
  videos: [],
  setCallExpanded: vi.fn(),
  toggleMute: vi.fn(),
  toggleCamera: vi.fn(),
  toggleScreen: vi.fn(),
  toggleDeafen: vi.fn(),
  hangUp: vi.fn(),
  inviteToCall: vi.fn(),
  setUserVolume: vi.fn(),
  micId: '',
  spkId: '',
  camId: '',
  setMicId: vi.fn(),
  setSpkId: vi.fn(),
  setCamId: vi.fn(),
  audioProcessing: {
    echoCancellation: true,
    noiseSuppression: 'browser',
    autoGainControl: true,
    ownVoiceOnly: false,
    clickSuppression: false,
  },
  setAudioProcessing: vi.fn(),
  voiceTuning: { inputMode: 'voice' as 'voice' | 'ptt', vadThreshold: 12, pttKey: 'KeyV', micGain: 100 },
  setVoiceTuning: vi.fn(),
  noiseSuppressor: null,
  clickSuppressor: null,
}

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({
    token: 'test-token',
    user: mockUser,
  }),
}))

vi.mock('../app/AppData', () => ({
  // Подпись «был недавно» теперь отдельным хуком: она зависит от часов, а те тикают
  // в своём контексте, чтобы тик не перерисовывал всё приложение (см. app/Clock.tsx).
  useLastSeenLabel: () => () => 'онлайн',
  useAppData: () => ({
    nameOf: (u: { displayName?: string; username: string }) => u.displayName || u.username,
    conversations: [],
    online: new Set(),
    unreadDms: { 'user-2': 3 },
    friends: [],
    socket: null,
    sendDm: vi.fn(),
    markDmRead: vi.fn(),
    setActiveDm: vi.fn(),
  }),
}))

// Чат звонка живёт в VoiceProvider (его открывает и плашка сообщения), поэтому мок
// обязан ПОМНИТЬ состояние, иначе кнопка чата нажимается вхолостую.
vi.mock('../app/VoiceProvider', async () => {
  const { useState } = await vi.importActual<typeof import('react')>('react')
  return {
    useVoiceCtx: () => {
      const [callChatOpen, setCallChatOpen] = useState(false)
      return { ...mockVoice, callChatOpen, setCallChatOpen }
    },
    useVoiceLive: () => ({ speaking: mockVoice.speaking, ping: mockVoice.ping, quality: mockVoice.quality }),
  }
})

vi.mock('../lib/platform/mobileAudio', () => ({
  isMobileAudioPath: () => platform.mobileAudioPath,
}))

vi.mock('../hooks/useIsMobile', () => ({
  useIsMobile: () => mobileLayout,
  useMediaQuery: () => compactCallViewport,
}))

vi.mock('../lib/net/api', () => ({
  api: {
    getDmMessages: vi.fn().mockResolvedValue({ messages: [], peerReadAt: null }),
    getPinnedDms: vi.fn().mockResolvedValue({ messages: [] }),
  },
}))

vi.mock('../lib/crypto/e2ee', () => ({
  decryptList: async (_peerId: string, list: unknown[]) => list,
  getStatus: vi.fn().mockResolvedValue('unavailable'),
  encryptFile: vi.fn().mockResolvedValue({ blob: new Blob(), keyB64: 'key' }),
}))

afterEach(() => {
  cleanup()
  mobileLayout = false
  compactCallViewport = false
  platform.mobileAudioPath = false
  mockVoice.isConnected = true
  mockVoice.quality = 'excellent'
  vi.clearAllMocks()
})

describe('CallScreen - кнопка открытия чата в личном звонке', () => {
  it('не объявляет хорошую связь до подключения медиа', () => {
    mockVoice.isConnected = false
    render(<MemoryRouter><CallScreen /></MemoryRouter>)
    expect(screen.queryByText('Связь хорошая')).toBeNull()
    expect(screen.getAllByText(/Подключаемся/).length).toBeGreaterThan(0)
    expect(screen.queryByText(/^Созвон идёт/)).toBeNull()
  })

  it('показывает потерю связи и переподключение вместо успешного состояния', () => {
    mockVoice.isConnected = false
    mockVoice.quality = 'lost'
    render(<MemoryRouter><CallScreen /></MemoryRouter>)
    expect(screen.queryByText('Связь хорошая')).toBeNull()
    expect(screen.getAllByText('Связь потеряна').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Переподключаемся/).length).toBeGreaterThan(0)
  })
  it('отображает бейдж непрочитанных сообщений на кнопке чата', () => {
    render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    const chatBtns = screen.getAllByRole('button', { name: /^Чат(?:,|$)/i })
    expect(chatBtns.length).toBeGreaterThan(0)
    // бейдж показывается как '3'
    expect(screen.getAllByText('3').length).toBeGreaterThan(0)
  })

  it('при нажатии на кнопку чата переключает состояние и открывает чат-панель', () => {
    const { container } = render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    const chatOverlay = container.querySelector('.cs-chat-inline')
    expect(chatOverlay?.classList.contains('open')).toBe(false)

    // Кликаем по кнопке вызова чата
    const chatBtn = screen.getAllByRole('button', { name: /^Чат(?:,|$)/i })[0]
    fireEvent.click(chatBtn)

    expect(chatOverlay?.classList.contains('open')).toBe(true)

    // Повторное нажатие закрывает чат
    fireEvent.click(chatBtn)
    expect(chatOverlay?.classList.contains('open')).toBe(false)
  })

  it('помечает сцену открытым чатом, чтобы фокусная плитка не растягивалась полосой', () => {
    const { container } = render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    const tile = container.querySelector('.cs-tile') as HTMLElement
    expect(tile).toBeTruthy()
    fireEvent.click(tile)
    expect(container.querySelector('.cs-stage')?.classList.contains('chat-open')).toBe(false)

    fireEvent.click(screen.getAllByRole('button', { name: /^Чат(?:,|$)/i })[0])
    expect(container.querySelector('.cs-stage')?.classList.contains('chat-open')).toBe(true)
    expect(container.querySelector('.cs-tile.focus')).toBeTruthy()
    const focusAvatar = container.querySelector('.cs-tile.focus .ui-avatar') as HTMLElement
    expect(focusAvatar.style.width).toBe('96px')
    expect(focusAvatar.style.height).toBe('96px')
  })

  it('уменьшает аватар фокусной плитки в низком окне', () => {
    compactCallViewport = true
    const { container } = render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    fireEvent.click(container.querySelector('.cs-tile') as HTMLElement)
    let focusAvatar = container.querySelector('.cs-tile.focus .ui-avatar') as HTMLElement
    expect(focusAvatar.style.width).toBe('80px')
    expect(focusAvatar.style.height).toBe('80px')

    fireEvent.click(screen.getAllByRole('button', { name: /^Чат(?:,|$)/i })[0])
    focusAvatar = container.querySelector('.cs-tile.focus .ui-avatar') as HTMLElement
    expect(focusAvatar.style.width).toBe('64px')
    expect(focusAvatar.style.height).toBe('64px')
  })

  it('открывает настройки из нижней панели и применяет выбранный фильтр', () => {
    render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    expect(screen.queryByText('Устройства')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Открыть настройки звонка' }))
    expect(screen.getByRole('dialog', { name: 'Настройки звонка' })).toBeTruthy()
    expect(screen.getByText('Устройства')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Умное' }))
    expect(mockVoice.setAudioProcessing).toHaveBeenCalledWith({
      ...mockVoice.audioProcessing,
      noiseSuppression: 'smartnet',
    })
  })

  it('на мобильном аудиотракте оставляет только системную обработку', () => {
    platform.mobileAudioPath = true
    render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Открыть настройки звонка' }))
    const dialog = screen.getByRole('dialog', { name: 'Настройки звонка' })
    expect(within(dialog).getByRole('button', { name: 'Системное' })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: 'Умное' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Сильное' })).toBeNull()
  })

  it('на узком экране показывает настройки только в нижней панели', () => {
    mobileLayout = true
    const { container } = render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    expect(container.querySelector('.cs-mhead-actions')?.querySelectorAll('button')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Открыть настройки звонка' })).toHaveLength(1)
  })

  it('помечает документ, чтобы скрыть гамбургер фоновой страницы', () => {
    const { unmount } = render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    expect(document.documentElement.classList.contains('call-screen-open')).toBe(true)
    unmount()
    expect(document.documentElement.classList.contains('call-screen-open')).toBe(false)
  })

  it('открывает и закрывает планшетную панель параметров звонка', () => {
    const { container } = render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>
    )

    const panel = container.querySelector('#call-params-panel')
    expect(panel?.classList.contains('open')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Открыть параметры звонка' }))
    expect(panel?.classList.contains('open')).toBe(true)
    expect(container.querySelector('.cs-params-backdrop')).toBeTruthy()

    fireEvent.click(container.querySelector('.cs-params-close') as HTMLButtonElement)
    expect(panel?.classList.contains('open')).toBe(false)
    expect(container.querySelector('.cs-params-backdrop')).toBeNull()
  })
})

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import CallScreen from './CallScreen'

let mobileLayout = false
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
  participants: [
    { identity: 'user-1', username: 'alice', name: 'Алиса', avatarUrl: null, isLocal: true, micMuted: false },
    { identity: 'user-2', username: 'bob', name: 'Боб', avatarUrl: null, isLocal: false, micMuted: false },
  ],
  muted: false,
  cameraOn: false,
  screenOn: false,
  deafened: false,
  micError: false,
  callSeconds: 120,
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
    noiseSuppression: 'browser' as 'off' | 'browser' | 'smartnet' | 'deep',
    autoGainControl: true,
  },
  setAudioProcessing: vi.fn(),
  // Тип расширен намеренно: false здесь значит «нейросеть пробовала подняться и НЕ
  // смогла», а это единственное состояние, о котором экран ещё говорит вслух.
  noiseSuppressor: null as boolean | null,
  clickSuppressor: null as boolean | null,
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

vi.mock('../app/VoiceProvider', () => ({
  useVoiceCtx: () => mockVoice,
}))

vi.mock('../lib/platform/mobileAudio', () => ({
  isMobileAudioPath: () => platform.mobileAudioPath,
}))

vi.mock('../hooks/useIsMobile', () => ({
  useIsMobile: () => mobileLayout,
}))

vi.mock('../lib/net/api', () => ({
  api: {
    getDmMessages: vi.fn().mockResolvedValue({ messages: [], peerReadAt: null }),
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
  platform.mobileAudioPath = false
  vi.clearAllMocks()
})

describe('CallScreen — выбор шумодава в звонке', () => {
  function openFilters() {
    render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText('Открыть настройки звонка'))
    return screen.getByText('Фильтры микрофона').closest('.cs-settings-section') as HTMLElement
  }

  // В секции ДВЕ надписи с классом .cs-filter-hint: подпись под выбором режима и
  // общая заметка внизу («Изменения сохраняются сразу»). Нужна только первая.
  function noiseHintOf(section: HTMLElement) {
    return section.querySelector('.cs-filter-modes + .cs-filter-hint')
  }

  it('предлагает те же четыре режима, что и настройки', () => {
    const section = openFilters()
    const labels = within(section)
      .getAllByRole('button')
      .map((b) => b.textContent?.trim())
      .filter((t) => ['Выкл', 'Обычное', 'Умное', 'Сильное'].includes(t || ''))
    expect(labels).toEqual(['Выкл', 'Обычное', 'Умное', 'Сильное'])
  })

  it('подсвечивает текущий режим', () => {
    const section = openFilters()
    const active = within(section).getAllByRole('button').filter((b) => b.className.includes('active'))
    expect(active).toHaveLength(1)
    expect(active[0].textContent?.trim()).toBe('Обычное')
  })

  it('переключение отдаёт новый режим и НЕ теряет остальные настройки', () => {
    const section = openFilters()
    fireEvent.click(within(section).getByText('Умное'))
    expect(mockVoice.setAudioProcessing).toHaveBeenCalledWith({
      echoCancellation: true,
      noiseSuppression: 'smartnet',
      autoGainControl: true,
    })
  })

  it('каждый режим отдаёт своё значение', () => {
    const section = openFilters()
    for (const [label, value] of [['Выкл', 'off'], ['Умное', 'smartnet'], ['Сильное', 'deep']] as const) {
      fireEvent.click(within(section).getByText(label))
      const last = mockVoice.setAudioProcessing.mock.calls.at(-1)?.[0]
      expect(last.noiseSuppression).toBe(value)
    }
  })

  it('на мобильном тракте выбора нет — только системное, и оно не нажимается', () => {
    platform.mobileAudioPath = true
    const section = openFilters()
    const buttons = within(section).getAllByRole('button').filter((b) => b.className.includes('cs-filter-mode'))
    expect(buttons).toHaveLength(1)
    expect(buttons[0].textContent?.trim()).toBe('Системное')
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true)
  })

  // Описания режимов убраны (2026-08-21). Осталось ТОЛЬКО состояние: незапустившаяся
  // нейросеть — единственный признак того, что человек говорит через браузерный
  // шумодав, считая, что у него «Умное».
  it('без нейрорежима подписи нет вовсе', () => {
    const section = openFilters()
    expect(noiseHintOf(section)).toBeNull()
  })

  it('в нейрорежиме молчит, пока модель поднимается', () => {
    mockVoice.audioProcessing.noiseSuppression = 'smartnet'
    mockVoice.noiseSuppressor = null
    const section = openFilters()
    expect(noiseHintOf(section)).toBeNull()
    mockVoice.audioProcessing.noiseSuppression = 'browser'
  })

  it('сообщает, когда нейросеть не запустилась', () => {
    mockVoice.audioProcessing.noiseSuppression = 'smartnet'
    mockVoice.noiseSuppressor = false
    const section = openFilters()
    expect(noiseHintOf(section)?.textContent).toContain('не запустился')
    mockVoice.audioProcessing.noiseSuppression = 'browser'
    mockVoice.noiseSuppressor = null
  })
})

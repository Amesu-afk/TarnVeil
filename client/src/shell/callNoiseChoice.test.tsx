// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import CallScreen from './CallScreen'
import { micToggles } from '../lib/audio/micControls'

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
    noiseSuppression: 'browser' as 'off' | 'browser' | 'smartnet' | 'deep',
    autoGainControl: true,
    ownVoiceOnly: false,
    clickSuppression: false,
  },
  setAudioProcessing: vi.fn(),
  voiceTuning: { inputMode: 'voice' as 'voice' | 'ptt', vadThreshold: 12, pttKey: 'KeyV', micGain: 100 },
  setVoiceTuning: vi.fn(),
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
  useMediaQuery: () => false,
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
      ...mockVoice.audioProcessing,
      noiseSuppression: 'smartnet',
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

  // Настройки звонка и настройки профиля берут набор из одного места
  // (lib/audio/micControls). Раньше в звонке были только шумодав, эхо и автоусиление:
  // подавление щелчков и дальние голоса приходилось искать в профиле, вылезая из звонка.
  it('показывает те же тумблеры обработки, что и настройки', () => {
    const section = openFilters()
    const titles = within(section)
      .getAllByRole('button')
      .filter((b) => b.className.includes('cs-filter-toggle'))
      .map((b) => b.querySelector('strong')?.textContent)
    expect(titles).toEqual(
      micToggles(mockVoice.audioProcessing, { androidAudioPath: false, clickStatus: null }).map((t) => t.title),
    )
  })

  it('переключение щелчков сохраняет остальные настройки', () => {
    const section = openFilters()
    fireEvent.click(within(section).getByText('Подавление щелчков'))
    expect(mockVoice.setAudioProcessing).toHaveBeenCalledWith({
      ...mockVoice.audioProcessing,
      clickSuppression: true,
    })
  })

  // Посреди разговора чаще всего лезут именно за этим: «меня не слышно», «шумно жму».
  it('даёт режим микрофона, порог и громкость — как в настройках', () => {
    render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText('Открыть настройки звонка'))
    // «Микрофон» на панели встречается дважды: заголовок раздела и подпись устройства.
    const section = screen
      .getByText('Микрофон', { selector: '.cs-settings-section-title' })
      .closest('.cs-settings-section') as HTMLElement
    const modes = within(section)
      .getAllByRole('button')
      .filter((b) => b.className.includes('cs-filter-mode'))
      .map((b) => b.textContent?.trim())
    expect(modes).toEqual(['Активация голосом', 'По кнопке'])

    fireEvent.change(within(section).getByLabelText('Порог активации'), { target: { value: '35' } })
    expect(mockVoice.setVoiceTuning).toHaveBeenCalledWith({ ...mockVoice.voiceTuning, vadThreshold: 35 })

    fireEvent.change(within(section).getByLabelText('Громкость микрофона'), { target: { value: '150' } })
    expect(mockVoice.setVoiceTuning).toHaveBeenCalledWith({ ...mockVoice.voiceTuning, micGain: 150 })
  })

  it('в режиме «по кнопке» вместо порога показывает клавишу', () => {
    mockVoice.voiceTuning.inputMode = 'ptt'
    render(
      <MemoryRouter>
        <CallScreen />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByLabelText('Открыть настройки звонка'))
    // «Микрофон» на панели встречается дважды: заголовок раздела и подпись устройства.
    const section = screen
      .getByText('Микрофон', { selector: '.cs-settings-section-title' })
      .closest('.cs-settings-section') as HTMLElement
    expect(within(section).queryByLabelText('Порог активации')).toBeNull()
    const key = within(section).getByText('V')
    fireEvent.click(key)
    expect(within(section).getByText('Нажмите клавишу…')).toBeTruthy()
    fireEvent.keyDown(window, { code: 'KeyF' })
    expect(mockVoice.setVoiceTuning).toHaveBeenCalledWith({ ...mockVoice.voiceTuning, pttKey: 'KeyF' })
    mockVoice.voiceTuning.inputMode = 'voice'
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
    // Текст теперь общий с настройками профиля (lib/audio/micControls).
    expect(noiseHintOf(section)?.textContent).toContain('Не удалось включить на этом устройстве')
    mockVoice.audioProcessing.noiseSuppression = 'browser'
    mockVoice.noiseSuppressor = null
  })
})

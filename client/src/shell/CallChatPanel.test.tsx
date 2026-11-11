// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import CallChatPanel, { CALL_CHAT_MIN_HEIGHT, clampCallChatPanelHeight } from './CallChatPanel'
import type { PersonUser, DMMessage } from '../app/AppData'
import { resetLinkPreviewCacheForTests } from '../lib/net/linkPreviewLoader'

const mockUser = {
  id: 'user-1',
  username: 'alice',
  displayName: 'Алиса',
  avatarUrl: null,
}

const mockPeer: PersonUser = {
  id: 'user-2',
  username: 'bob',
  displayName: 'Боб',
  avatarUrl: null,
}

const mockSocket = {
  connected: true,
  on: vi.fn(),
  off: vi.fn(),
  timeout: vi.fn(),
}

const mockSendDm = vi.fn()
const mockEditDm = vi.fn()
const mockDeleteDm = vi.fn()
const mockMarkDmRead = vi.fn()
const mockSetActiveDm = vi.fn()
const mockSocketEmit = vi.fn()

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({
    token: 'test-token',
    user: mockUser,
  }),
}))

vi.mock('../app/AppData', () => ({
  useAppData: () => ({
    socket: mockSocket,
    sendDm: mockSendDm,
    editDm: mockEditDm,
    deleteDm: mockDeleteDm,
    markDmRead: mockMarkDmRead,
    setActiveDm: mockSetActiveDm,
    nameOf: (u: PersonUser) => u.displayName || u.username,
  }),
}))

const mockGetDmMessages = vi.fn()
const mockGetLinkPreview = vi.fn()
const mockTogglePinDm = vi.fn()
const mockWriteText = vi.fn()
const mockGetPinnedDms = vi.fn().mockResolvedValue({ messages: [] })
const mockUploadFile = vi.fn()

vi.mock('../lib/net/api', () => ({
  api: {
    getDmMessages: (...args: unknown[]) => mockGetDmMessages(...args),
    getLinkPreview: (...args: unknown[]) => mockGetLinkPreview(...args),
    togglePinDm: (...args: unknown[]) => mockTogglePinDm(...args),
    getPinnedDms: (...args: unknown[]) => mockGetPinnedDms(...args),
    searchGifs: vi.fn().mockResolvedValue({ items: [], hasNext: false }),
    uploadFile: (...args: unknown[]) => mockUploadFile(...args),
  },
  fileUrl: (url: string) => url,
}))

vi.mock('../lib/crypto/e2ee', () => ({
  decryptList: async (_peerId: string, list: DMMessage[]) => list,
  decryptFile: vi.fn(),
  getStatus: vi.fn().mockResolvedValue('unavailable'),
  encryptFile: vi.fn().mockResolvedValue({ blob: new Blob(), keyB64: 'key' }),
}))

beforeEach(() => {
  resetLinkPreviewCacheForTests()
  mockGetLinkPreview.mockResolvedValue({})
  mockTogglePinDm.mockResolvedValue({ pinned: true })
  mockSocket.timeout.mockReturnValue({ emit: mockSocketEmit })
  mockSocketEmit.mockImplementation(
    (_event: string, payload: { messageId: string; emoji: string }, callback: (error: Error | null, response: unknown) => void) =>
      callback(null, {
        ok: true,
        messageId: payload.messageId,
        reactions: [{ emoji: payload.emoji, count: 1, mine: true }],
      })
  )
  mockWriteText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mockWriteText },
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('CallChatPanel (чат в звонке)', () => {
  it('не позволяет сжать панель ниже области, в которой видны сообщения', () => {
    expect(clampCallChatPanelHeight(120, 900)).toBe(CALL_CHAT_MIN_HEIGHT)
  })

  it('оставляет больше половины окна под сцену и элементы звонка', () => {
    expect(clampCallChatPanelHeight(600, 800)).toBe(360)
  })

  it('на невысоком окне дополнительно освобождает место под сцену', () => {
    expect(clampCallChatPanelHeight(600, 760)).toBe(258)
    expect(clampCallChatPanelHeight(600, 664)).toBe(CALL_CHAT_MIN_HEIGHT)
  })

  it('на очень низком окне оставляет чату компактную рабочую высоту', () => {
    expect(clampCallChatPanelHeight(600, 573)).toBe(195)
    expect(clampCallChatPanelHeight(600, 527)).toBe(192)
  })

  it('когда open=false, панель скрыта', () => {
    const { container } = render(<CallChatPanel peer={mockPeer} open={false} />)
    const panel = container.querySelector('.cs-chat-inline')
    expect(panel?.classList.contains('open')).toBe(false)
    expect(panel?.getAttribute('aria-hidden')).toBe('true')
    expect(mockGetDmMessages).not.toHaveBeenCalled()
  })

  it('когда open=true, загружает сообщения и подписывается на socket', async () => {
    mockGetDmMessages.mockResolvedValue({
      messages: [
        {
          id: 'msg-1',
          content: 'Привет в звонке!',
          createdAt: new Date().toISOString(),
          senderId: mockPeer.id,
          recipientId: mockUser.id,
        },
      ],
      peerReadAt: null,
    })

    render(<CallChatPanel peer={mockPeer} open={true} />)

    expect(mockSetActiveDm).toHaveBeenCalledWith(mockPeer.id)
    expect(mockMarkDmRead).toHaveBeenCalledWith(mockPeer.id)
    expect(mockGetDmMessages).toHaveBeenCalledWith(mockPeer.id, 'test-token', undefined, 50)

    await waitFor(() => {
      expect(screen.getByText('Привет в звонке!')).toBeTruthy()
    })

    expect(mockSocket.on).toHaveBeenCalledWith('dm_message', expect.any(Function))
    expect(mockSocket.on).toHaveBeenCalledWith('dm_message_updated', expect.any(Function))
  })

  it('показывает пропущенные звонки как системные плашки, а не пустые сообщения', async () => {
    mockGetDmMessages.mockResolvedValue({
      messages: [
        {
          id: 'missed-own',
          kind: 'missed_call',
          content: '',
          createdAt: '2026-08-11T09:15:00.000Z',
          senderId: mockUser.id,
          recipientId: mockPeer.id,
          sender: mockUser,
          recipient: mockPeer,
        },
        {
          id: 'missed-peer',
          kind: 'missed_call',
          content: '',
          createdAt: '2026-08-11T09:24:00.000Z',
          senderId: mockPeer.id,
          recipientId: mockUser.id,
          sender: mockPeer,
          recipient: mockUser,
        },
      ],
      peerReadAt: null,
      hasMore: false,
      nextCursor: null,
    })

    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)

    await waitFor(() => expect(container.querySelectorAll('.ms-system')).toHaveLength(2))
    expect(screen.getByText('Вы звонили — не дозвонились')).toBeTruthy()
    expect(screen.getByText('Пропущенный звонок')).toBeTruthy()
    expect(container.querySelectorAll('.cs-chat-msg-row')).toHaveLength(0)
  })

  it('показывает кнопку копирования для текста и ссылки сообщения', async () => {
    mockGetDmMessages.mockResolvedValue({
      messages: [
        {
          id: 'msg-text',
          content: 'Текст для копирования',
          createdAt: new Date().toISOString(),
          senderId: mockPeer.id,
          recipientId: mockUser.id,
        },
        {
          id: 'msg-link',
          content: 'https://example.com/article',
          createdAt: new Date().toISOString(),
          senderId: mockPeer.id,
          recipientId: mockUser.id,
        },
      ],
      peerReadAt: null,
    })

    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    await screen.findByText('Текст для копирования')

    const textBubble = screen.getByText('Текст для копирования').closest('.cs-chat-bubble') as HTMLElement
    fireEvent.click(textBubble)
    fireEvent.click(screen.getByRole('button', { name: /Копировать текст/ }))
    await waitFor(() => expect(mockWriteText).toHaveBeenCalledWith('Текст для копирования'))

    const getSelection = vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'для копирования',
    } as Selection)
    fireEvent.click(textBubble)
    expect(container.querySelector('.cs-chat-copy-action')).toBeNull()
    getSelection.mockRestore()

    const link = container.querySelector('.cs-chat-bubble .msg-link') as HTMLAnchorElement
    fireEvent.click(link)
    fireEvent.click(screen.getByRole('button', { name: /Копировать ссылку/ }))
    await waitFor(() => expect(mockWriteText).toHaveBeenCalledWith('https://example.com/article'))
    await waitFor(() => expect(container.querySelector('.cs-chat-copy-action')).toBeNull())
  })

  it('загружает заголовок страницы для карточки ссылки в материалах', async () => {
    const url = 'https://3dnews.ru/1145893/germaniya-zapustit-proekt'
    mockGetLinkPreview.mockResolvedValue({ title: 'Германия запустит новый проект', site: '3DNews' })
    mockGetDmMessages.mockResolvedValue({
      messages: [
        {
          id: 'link-title',
          content: url,
          createdAt: new Date().toISOString(),
          senderId: mockPeer.id,
          recipientId: mockUser.id,
          sender: mockPeer,
        },
      ],
      peerReadAt: null,
      hasMore: false,
      nextCursor: null,
    })

    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Материалы' }))
    const linksTab = await screen.findByRole('tab', { name: /Ссылки/ })
    Object.defineProperty(linksTab, 'scrollIntoView', { value: vi.fn() })
    fireEvent.click(linksTab)

    await waitFor(() => {
      expect(container.querySelector('.chat-media-link-card b')?.textContent).toBe('Германия запустит новый проект')
    })
    expect(mockGetLinkPreview).toHaveBeenCalledWith(url, 'test-token', expect.any(AbortSignal))
  })

  // Закрепить сообщение в звонке было можно, а увидеть закреплённые — нет: за ними
  // приходилось выходить в обычную переписку, то есть ронять экран звонка.
  it('показывает закреплённые сообщения в материалах и ведёт к ним по нажатию', async () => {
    const pinned: DMMessage = {
      id: 'pin-1',
      content: 'Адрес встречи: Ленина, 5',
      createdAt: new Date().toISOString(),
      senderId: mockPeer.id,
      recipientId: mockUser.id,
      pinned: true,
      sender: mockPeer,
    }
    mockGetDmMessages.mockResolvedValue({
      messages: [pinned],
      peerReadAt: null,
      hasMore: false,
      nextCursor: null,
    })
    mockGetPinnedDms.mockResolvedValue({ messages: [pinned] })

    render(<CallChatPanel peer={mockPeer} open={true} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Материалы' }))
    const materials = await screen.findByRole('complementary', { name: 'Материалы чата' })
    const item = await within(materials).findByTitle('Перейти к сообщению')
    expect(item.textContent).toContain('Адрес встречи')

    // Нажатие возвращает в ленту и подсвечивает сообщение.
    const row = document.querySelector<HTMLElement>('[data-call-message-id="pin-1"]')
    expect(row).toBeTruthy()
    Object.defineProperty(row!, 'scrollIntoView', { value: vi.fn() })
    fireEvent.click(item)
    expect(screen.getByRole('tab', { name: 'Чат' }).getAttribute('aria-selected')).toBe('true')
  })

  it('открепление из материалов убирает сообщение из списка', async () => {
    const pinned: DMMessage = {
      id: 'pin-2',
      content: 'Не забыть про счёт',
      createdAt: new Date().toISOString(),
      senderId: mockPeer.id,
      recipientId: mockUser.id,
      pinned: true,
      sender: mockPeer,
    }
    mockGetDmMessages.mockResolvedValue({ messages: [pinned], peerReadAt: null, hasMore: false, nextCursor: null })
    mockGetPinnedDms.mockResolvedValue({ messages: [pinned] })
    mockTogglePinDm.mockResolvedValue({ pinned: false })

    render(<CallChatPanel peer={mockPeer} open={true} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Материалы' }))
    const materials = await screen.findByRole('complementary', { name: 'Материалы чата' })
    fireEvent.click(await within(materials).findByRole('button', { name: 'Открепить сообщение' }))

    await waitFor(() => {
      expect(within(materials).queryByTitle('Перейти к сообщению')).toBeNull()
    })
    expect(mockTogglePinDm).toHaveBeenCalledWith('pin-2', 'test-token')
  })

  it('показывает материалы переписки отдельной вкладкой и рендерит голосовое сообщение плеером', async () => {
    const voiceMessage: DMMessage = {
      id: 'voice-1',
      content: '',
      createdAt: new Date().toISOString(),
      senderId: mockPeer.id,
      recipientId: mockUser.id,
      attachmentUrl: '/uploads/voice.webm',
      attachmentName: 'Голосовое сообщение.webm',
      attachmentType: 'audio/webm',
      attachmentSize: 4096,
      sender: mockPeer,
    }
    mockGetDmMessages.mockResolvedValue({
      messages: [voiceMessage],
      peerReadAt: null,
      hasMore: false,
      nextCursor: null,
    })

    render(<CallChatPanel peer={mockPeer} open={true} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Материалы' }))
    const materials = await screen.findByRole('complementary', { name: 'Материалы чата' })
    const voiceTab = await screen.findByRole('tab', { name: /Голосовые/ })
    expect(screen.getByRole('tab', { name: 'Материалы' }).getAttribute('aria-selected')).toBe('true')
    Object.defineProperty(voiceTab, 'scrollIntoView', { value: vi.fn() })
    fireEvent.click(voiceTab)

    expect(materials.textContent).toContain('Голосовое сообщение')
    expect(screen.getAllByRole('button', { name: 'Воспроизвести' })).toHaveLength(1)
  })

  it('оставляет сверху только чат и материалы, а ссылки открывает внутри материалов', async () => {
    mockGetDmMessages.mockResolvedValue({
      messages: [],
      peerReadAt: null,
      hasMore: false,
      nextCursor: null,
    })

    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    const layout = container.querySelector('.cs-chat-layout')
    const materials = container.querySelector('.cs-chat-materials')
    const chatTab = screen.getByRole('tab', { name: 'Чат' })
    const materialsTab = screen.getByRole('tab', { name: 'Материалы' })
    const topTabs = container.querySelector('.cs-chat-nav')?.querySelectorAll('[role="tab"]')

    expect(layout?.getAttribute('data-view')).toBe('chat')
    expect(materials?.getAttribute('aria-hidden')).toBe('true')
    expect(topTabs).toHaveLength(2)
    expect(Array.from(topTabs || []).map((tab) => tab.textContent)).toEqual(['Чат', 'Материалы'])

    fireEvent.click(materialsTab)

    expect(layout?.getAttribute('data-view')).toBe('materials')
    expect(materialsTab.getAttribute('aria-selected')).toBe('true')
    expect(materials?.getAttribute('aria-hidden')).toBe('false')

    fireEvent.click(chatTab)

    expect(layout?.getAttribute('data-view')).toBe('chat')
    expect(materials?.getAttribute('aria-hidden')).toBe('true')

    fireEvent.click(materialsTab)
    const linksTab = await screen.findByRole('tab', { name: /Ссылки/ })
    Object.defineProperty(linksTab, 'scrollIntoView', { value: vi.fn() })
    fireEvent.click(linksTab)

    expect(layout?.getAttribute('data-view')).toBe('materials')
    expect(linksTab.getAttribute('aria-selected')).toBe('true')
    expect(materials?.querySelector('.chat-media-tab.active')?.textContent).toContain('Ссылки')
    expect(screen.queryByLabelText('Показать материалы чата')).toBeNull()
  })

  it('не показывает отдельный крестик закрытия — чат переключается основной кнопкой звонка', () => {
    render(<CallChatPanel peer={mockPeer} open={true} />)
    expect(screen.queryByLabelText('Закрыть чат')).toBeNull()
  })

  it('открывает большой пикер поверх чата и оставляет доступными GIF и стикеры', () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    const panel = container.querySelector('.cs-chat-inline')

    fireEvent.click(screen.getByTitle('Эмодзи, GIF и стикеры'))

    expect(panel?.classList.contains('picker-open')).toBe(true)
    expect(screen.getByRole('button', { name: 'GIF' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Стикеры' })).toBeTruthy()
  })

  it('ограничивает высоту при перетаскивании панели вниз', () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    const panel = container.querySelector<HTMLElement>('.cs-chat-inline')
    const grab = screen.getByTitle('Потяните вверх или вниз для изменения размера чата')

    fireEvent.mouseDown(grab, { clientY: 200 })
    fireEvent.mouseMove(window, { clientY: 1000 })
    fireEvent.mouseUp(window)

    expect(panel?.style.height).toBe(`${CALL_CHAT_MIN_HEIGHT}px`)
  })

  it('отправка сообщения вызывает sendDm', async () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    mockSendDm.mockResolvedValue({
      id: 'msg-sent',
      content: 'Тестовое сообщение',
      createdAt: new Date().toISOString(),
      senderId: mockUser.id,
      recipientId: mockPeer.id,
      delivery: 'sent',
    })

    render(<CallChatPanel peer={mockPeer} open={true} />)

    await waitFor(() => {
      expect(screen.getByText('Сообщений пока нет')).toBeTruthy()
    })

    const input = screen.getByPlaceholderText('Написать сообщение…')
    fireEvent.change(input, { target: { value: 'Тестовое сообщение' } })

    const sendBtn = screen.getByTitle('Отправить')
    fireEvent.click(sendBtn)

    expect(mockSendDm).toHaveBeenCalledWith(
      mockPeer,
      'Тестовое сообщение',
      undefined,
      undefined,
      expect.any(String),
      undefined
    )
    await waitFor(() => {
      expect(screen.getByText('Тестовое сообщение')).toBeTruthy()
    })
  })

  // На Android тап по кнопке отправки уводил фокус из поля, и система прятала
  // экранную клавиатуру — после каждой реплики её открывали заново.
  it('после отправки оставляет фокус в поле ввода — иначе на телефоне закрывается клавиатура', async () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    mockSendDm.mockResolvedValue({
      id: 'msg-focus',
      content: 'Не теряй фокус',
      createdAt: new Date().toISOString(),
      senderId: mockUser.id,
      recipientId: mockPeer.id,
      delivery: 'sent',
    })

    render(<CallChatPanel peer={mockPeer} open={true} />)
    await waitFor(() => expect(screen.getByText('Сообщений пока нет')).toBeTruthy())

    const input = screen.getByPlaceholderText('Написать сообщение…')
    input.focus()
    fireEvent.change(input, { target: { value: 'Не теряй фокус' } })
    expect(document.activeElement).toBe(input)

    // Первый рубеж: mousedown на кнопке отменяется, поэтому браузер вообще не переводит
    // на неё фокус. Именно на mousedown фокус и назначается — на тапе это событие
    // совместимости, которое приходит перед click.
    const sendBtn = screen.getByTitle('Отправить')
    expect(fireEvent.mouseDown(sendBtn)).toBe(false)

    // Второй рубеж: если фокус всё же ушёл (отправка с клавиатуры, из пикера), он
    // возвращается. jsdom по клику фокус не двигает, поэтому уводим его руками —
    // иначе проверка была бы зелёной и без починки.
    input.blur()
    expect(document.activeElement).not.toBe(input)

    fireEvent.click(sendBtn)
    await waitFor(() => expect(mockSendDm).toHaveBeenCalled())
    expect(document.activeElement).toBe(input)
  })

  it('вокруг картинки оставляет тонкую обводку, как в обычной переписке', async () => {
    mockGetDmMessages.mockResolvedValue({
      messages: [
        {
          id: 'msg-photo',
          sender: mockPeer,
          content: '',
          createdAt: new Date().toISOString(),
          senderId: mockPeer.id,
          recipientId: mockUser.id,
          attachmentUrl: '/uploads/photo.jpg',
          attachmentType: 'image/jpeg',
          attachmentName: 'photo.jpg',
        },
        {
          id: 'msg-doc',
          sender: mockPeer,
          content: '',
          createdAt: new Date().toISOString(),
          senderId: mockPeer.id,
          recipientId: mockUser.id,
          attachmentUrl: '/uploads/plan.pdf',
          attachmentType: 'application/pdf',
          attachmentName: 'plan.pdf',
        },
      ],
      peerReadAt: null,
    })

    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    await waitFor(() => {
      expect(container.querySelector('[data-call-message-id="msg-photo"]')).toBeTruthy()
    })

    const photoBubble = container.querySelector('[data-call-message-id="msg-photo"] .cs-chat-bubble')
    expect(photoBubble?.classList.contains('slim')).toBe(true)
    // Обычный файл остаётся в плотном пузыре — обводка нужна только тому, что смотрят
    const docBubble = container.querySelector('[data-call-message-id="msg-doc"] .cs-chat-bubble')
    expect(docBubble?.classList.contains('slim')).toBe(false)
  })

  it('принимает файл, перетащенный в панель чата', async () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    mockUploadFile.mockResolvedValue({ url: '/uploads/plan.pdf', name: 'plan.pdf', mimeType: 'application/pdf', size: 10 })
    mockSendDm.mockResolvedValue({
      id: 'msg-file',
      content: '',
      createdAt: new Date().toISOString(),
      senderId: mockUser.id,
      recipientId: mockPeer.id,
      delivery: 'sent',
    })

    const { container } = render(<CallChatPanel peer={mockPeer} open={true} />)
    await waitFor(() => {
      expect(screen.getByText('Сообщений пока нет')).toBeTruthy()
    })

    const zone = container.querySelector('.cs-chat-drop')!
    const file = new File(['x'], 'plan.pdf', { type: 'application/pdf' })
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: '' }
    fireEvent.dragEnter(zone, { dataTransfer })
    expect(screen.getByText('Отпустите, чтобы прикрепить')).toBeTruthy()
    fireEvent.drop(zone, { dataTransfer })

    await waitFor(() => {
      expect(mockUploadFile).toHaveBeenCalledWith(file, 'test-token')
    })
    await waitFor(() => {
      expect(mockSendDm).toHaveBeenCalledWith(
        mockPeer,
        '',
        expect.objectContaining({ name: 'plan.pdf' }),
        undefined,
        expect.any(String),
        undefined
      )
    })
  })

  it('сохраняет скриншот из буфера перед отправкой и отправляет его вместе с подписью', async () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    const file = new File(['screenshot'], 'image.png', { type: 'image/png' })
    mockUploadFile.mockResolvedValue({ url: '/uploads/image.png', name: file.name, type: file.type, size: file.size })
    mockSendDm.mockResolvedValue({
      id: 'msg-screenshot', content: '', createdAt: new Date().toISOString(),
      senderId: mockUser.id, recipientId: mockPeer.id, delivery: 'sent',
    })
    render(<CallChatPanel peer={mockPeer} open={true} />)
    await screen.findByText('Сообщений пока нет')
    const textarea = screen.getByPlaceholderText('Написать сообщение…') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Подпись к скриншоту' } })

    fireEvent.paste(textarea, {
      clipboardData: { files: [file], items: [{ kind: 'file', type: file.type, getAsFile: () => file }] },
    })

    expect(screen.getByRole('button', { name: 'Убрать image.png' })).toBeTruthy()
    expect(textarea.value).toBe('Подпись к скриншоту')
    expect(mockUploadFile).not.toHaveBeenCalled()
    expect(mockSendDm).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))
    await waitFor(() => expect(mockUploadFile).toHaveBeenCalledExactlyOnceWith(file, 'test-token'))
    await waitFor(() => expect(mockSendDm).toHaveBeenCalledTimes(1))
    expect(mockSendDm).toHaveBeenCalledWith(mockPeer, 'Подпись к скриншоту', expect.objectContaining({ name: 'image.png' }), undefined, expect.any(String), undefined)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Убрать image.png' })).toBeNull())
  })

  it('позволяет убрать вставленный скриншот без загрузки и отправки', async () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    render(<CallChatPanel peer={mockPeer} open={true} />)
    await screen.findByText('Сообщений пока нет')
    const file = new File(['screenshot'], 'image.png', { type: 'image/png' })

    fireEvent.paste(screen.getByPlaceholderText('Написать сообщение…'), { clipboardData: { files: [file], items: [] } })
    expect(screen.getByRole('button', { name: 'Отправить' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Убрать image.png' }))

    expect(screen.queryByRole('button', { name: 'Отправить' })).toBeNull()
    expect(mockUploadFile).not.toHaveBeenCalled()
    expect(mockSendDm).not.toHaveBeenCalled()
  })

  it('сохраняет скриншот и подпись, если загрузка не удалась', async () => {
    mockGetDmMessages.mockResolvedValue({ messages: [], peerReadAt: null })
    mockUploadFile.mockRejectedValueOnce(new Error('upload failed'))
    render(<CallChatPanel peer={mockPeer} open={true} />)
    await screen.findByText('Сообщений пока нет')
    const file = new File(['screenshot'], 'image.png', { type: 'image/png' })
    const textarea = screen.getByPlaceholderText('Написать сообщение…') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Подпись' } })
    fireEvent.paste(textarea, { clipboardData: { files: [file], items: [] } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

    await screen.findByText('Не удалось загрузить файл')
    expect(screen.getByRole('button', { name: 'Убрать image.png' })).toBeTruthy()
    expect(textarea.value).toBe('Подпись')
    expect(mockSendDm).not.toHaveBeenCalled()
  })

  it('позволяет ответить на сообщение и сохраняет связь с оригиналом', async () => {
    const source: DMMessage = {
      id: 'reply-source',
      content: 'Исходное сообщение',
      createdAt: new Date().toISOString(),
      senderId: mockPeer.id,
      recipientId: mockUser.id,
      sender: mockPeer,
    }
    mockGetDmMessages.mockResolvedValue({ messages: [source], peerReadAt: null })
    mockSendDm.mockResolvedValue({
      id: 'reply-result',
      content: 'Мой ответ',
      createdAt: new Date().toISOString(),
      senderId: mockUser.id,
      recipientId: mockPeer.id,
      sender: mockUser,
      replyToId: source.id,
      replyTo: source,
      delivery: 'sent',
    })

    render(<CallChatPanel peer={mockPeer} open={true} />)
    await screen.findByText('Исходное сообщение')
    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    fireEvent.click(screen.getByRole('button', { name: 'Ответить' }))

    expect(screen.getByText('Ответ для Боб')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Написать сообщение…'), { target: { value: 'Мой ответ' } })
    fireEvent.click(screen.getByTitle('Отправить'))

    expect(mockSendDm).toHaveBeenCalledWith(
      mockPeer,
      'Мой ответ',
      undefined,
      undefined,
      expect.any(String),
      source.id
    )
  })

  it('поддерживает реакции, редактирование, закрепление и удаление как обычный чат', async () => {
    const ownMessage: DMMessage = {
      id: 'own-actions',
      content: 'Сообщение с действиями',
      createdAt: new Date().toISOString(),
      senderId: mockUser.id,
      recipientId: mockPeer.id,
      sender: mockUser,
    }
    mockGetDmMessages.mockResolvedValue({ messages: [ownMessage], peerReadAt: null })
    mockEditDm.mockResolvedValue({ ...ownMessage, content: 'Изменённый текст', editedAt: new Date().toISOString() })
    mockDeleteDm.mockResolvedValue({ ...ownMessage, content: '', deletedAt: new Date().toISOString() })
    Object.defineProperty(window, 'confirm', { configurable: true, value: vi.fn(() => true) })

    render(<CallChatPanel peer={mockPeer} open={true} />)
    await screen.findByText('Сообщение с действиями')

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    fireEvent.click(screen.getByTitle('Реакция 👍'))
    await waitFor(() =>
      expect(mockSocketEmit).toHaveBeenCalledWith(
        'dm_reaction_toggle',
        { messageId: ownMessage.id, emoji: '👍' },
        expect.any(Function)
      )
    )
    // Реакция — часть пузыря, а не отдельная плашка под ним.
    const bubble = screen.getByText('Сообщение с действиями').closest('.cs-chat-bubble') as HTMLElement
    await waitFor(() => expect(bubble.querySelector('.ms-reactions')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    fireEvent.click(screen.getByRole('button', { name: 'Изменить' }))
    const editor = screen.getByPlaceholderText('Измените сообщение…')
    fireEvent.change(editor, { target: { value: 'Изменённый текст' } })
    fireEvent.click(screen.getByTitle('Сохранить изменения'))
    await waitFor(() => expect(mockEditDm).toHaveBeenCalledWith(mockPeer, ownMessage.id, 'Изменённый текст'))

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    fireEvent.click(screen.getByRole('button', { name: 'Закрепить' }))
    await waitFor(() => expect(mockTogglePinDm).toHaveBeenCalledWith(ownMessage.id, 'test-token'))

    fireEvent.click(screen.getByRole('button', { name: 'Действия сообщения' }))
    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(mockDeleteDm).toHaveBeenCalledWith(mockPeer, ownMessage.id))
  })
})

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const controls = vi.hoisted(() => ({
  isMobile: true,
  userId: 'u2',
  getUserMedia: vi.fn(),
  uploadFile: vi.fn(),
  sendDm: vi.fn(),
  createCircleCapture: vi.fn(),
  switchCamera: vi.fn(),
  secretStatus: 'peer-not-ready' as 'active' | 'peer-not-ready' | 'not-configured' | 'unavailable',
  encryptFile: vi.fn(),
}))
const me = { id: 'u1', username: 'me', avatarUrl: null, isAdmin: false }
const peer = { id: 'u2', username: 'anna', avatarUrl: null }
const appData = {
  socket: null,
  friends: [peer],
  conversations: [],
  online: new Set<string>(),
  nicknames: {},
  favorites: new Set<string>(),
  nameOf: (user: { username: string }) => user.username,
  sendDm: controls.sendDm,
  editDm: vi.fn(),
  deleteDm: vi.fn(),
  markDmRead: vi.fn(),
  setActiveDm: vi.fn(),
  notifyDmTyping: vi.fn(),
  setFriendNickname: vi.fn(),
  toggleFavorite: vi.fn(),
  removeFriend: vi.fn(),
  deleteDmConversation: vi.fn(),
  statusOf: () => null,
}
vi.mock('../app/AppContext', () => ({ useAppCtx: () => ({ user: me, token: 'test-token' }) }))
vi.mock('../app/AppData', () => ({
  useAppData: () => appData,
  useAppActions: () => appData,
  usePresence: () => appData,
  useKnownUsers: () => ({ users: { [me.id]: me, [peer.id]: peer }, peers: [peer] }),
  useLastSeenLabel: () => () => 'недавно',
}))
vi.mock('../app/VoiceProvider', () => ({ useVoiceCtx: () => ({ callPeer: null }) }))
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => controls.isMobile }))
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useParams: () => ({ userId: controls.userId }),
}))
vi.mock('../lib/net/api', () => ({
  api: {
    getDmMessages: vi.fn(async () => ({ messages: [] })),
    getCommonServers: vi.fn(async () => ({ servers: [] })),
    getPinnedDms: vi.fn(async () => ({ messages: [] })),
    uploadFile: controls.uploadFile,
  },
  fileUrl: (value: string) => value,
}))
vi.mock('../lib/crypto/e2ee', () => ({
  getStatus: vi.fn(async () => 'peer-not-ready'),
  secretStatusFor: vi.fn(async () => controls.secretStatus),
  safetyCode: vi.fn(async () => null),
  encryptFile: controls.encryptFile,
  decryptList: vi.fn(async (_peer: string, messages: unknown[]) => messages),
}))
vi.mock('../lib/platform/keyboardScroll', () => ({ pinChatToBottomDuringLayout: vi.fn() }))
vi.mock('../components/RecordWave', () => ({ default: () => null }))
vi.mock('../lib/circleCapture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/circleCapture')>()),
  createCircleCapture: controls.createCircleCapture,
}))
vi.mock('../components/DmAttachmentView', () => ({ default: () => null }))
vi.mock('./MessagesSidebar', () => ({ default: () => null }))

import DmPage from './DmPage'
import { CircleCameraSwitchError } from '../lib/circleCapture'

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  static isTypeSupported = () => true
  state: RecordingState = 'inactive'
  mimeType: string
  onstop: (() => void) | null = null
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
    this.mimeType = options?.mimeType || 'audio/webm'
    FakeMediaRecorder.instances.push(this)
  }
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['recorded-media'], { type: this.mimeType }) })
      this.onstop?.()
    })
  }
}
function createStream() {
  const stop = vi.fn()
  return { stop, stream: { getTracks: () => [{ stop }] } as unknown as MediaStream }
}
function pointer(target: Window | Element, type: string, values: Record<string, number | boolean> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1, button: 0, isPrimary: true, clientX: 300, clientY: 700 }, values)
  fireEvent(target, event)
  return event
}
async function advance(ms = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}
async function draw(path = '/messages/u2') {
  const view = render(<MemoryRouter initialEntries={[path]}><DmPage /></MemoryRouter>)
  await advance()
  return view
}
function recordButton() {
  return screen.getByRole('button', { name: /удерживайте для записи/ }) as HTMLButtonElement
}
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView
const originalAnimate = HTMLElement.prototype.animate
const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  controls.isMobile = true
  controls.userId = 'u2'
  FakeMediaRecorder.instances = []
  controls.getUserMedia.mockReset().mockResolvedValue(createStream().stream)
  controls.switchCamera.mockReset().mockResolvedValue('environment')
  controls.createCircleCapture.mockReset().mockImplementation(async (stream: MediaStream) => ({
    stream, canSwitchCamera: true, facingMode: 'user',
    switchCamera: controls.switchCamera,
    dispose: () => stream.getTracks().forEach(track => track.stop()),
  }))
  controls.uploadFile.mockReset().mockImplementation(async (file: File) => ({
    url: '/uploads/recording.webm', name: file.name, type: file.type, size: file.size,
  }))
  controls.secretStatus = 'peer-not-ready'
  controls.encryptFile.mockReset().mockImplementation(async () => ({
    blob: new Blob(['encrypted-media'], { type: 'image/png' }),
    keyB64: 'secret-file-key',
  }))
  controls.sendDm.mockReset().mockImplementation(async (_peer, content: string) => ({
    id: 'sent-1', senderId: 'u1', recipientId: 'u2', content, createdAt: new Date().toISOString(),
  }))
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia: controls.getUserMedia }, configurable: true,
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve() })) as unknown as typeof HTMLElement.prototype.animate
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('ms-comp-ic') ? new DOMRect(12, 678, 42, 42) : new DOMRect(278, 678, 44, 44)
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView
  HTMLElement.prototype.animate = originalAnimate
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices)
  else Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('DM screenshot paste', () => {
  it.each(['items', 'files'])('keeps a screenshot from clipboard %s as a pending attachment and preserves the draft', async (source) => {
    await draw()
    const screenshot = new File(['screenshot'], 'image.png', { type: 'image/png' })
    const textarea = screen.getByPlaceholderText('Сообщение…') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'Подпись к скриншоту' } })

    fireEvent.paste(textarea, {
      clipboardData: {
        files: source === 'files' ? [screenshot] : [],
        items: source === 'items' ? [{ kind: 'file', type: 'image/png', getAsFile: () => screenshot }] : [],
      },
    })
    await advance()

    expect(controls.uploadFile).toHaveBeenCalledExactlyOnceWith(screenshot, 'test-token')
    expect(screen.getByRole('button', { name: 'Убрать image.png' })).toBeTruthy()
    expect(textarea.value).toBe('Подпись к скриншоту')
    expect(controls.sendDm).not.toHaveBeenCalled()
  })
})

describe('mobile DM recordings', () => {
  it.each(['voice', 'video'])('preserves composer focus through %s hold, lock and manual sending', async (mode) => {
    await draw()
    if (mode === 'video') fireEvent.click(recordButton())
    const textarea = screen.getByPlaceholderText('Сообщение…') as HTMLTextAreaElement
    textarea.focus()
    const button = recordButton()
    const down = pointer(button, 'pointerdown')
    // Emulate the browser's default focus transfer, which jsdom does not do.
    if (!down.defaultPrevented) button.focus()
    expect(down.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(textarea)
    await advance(300)
    expect(document.activeElement).toBe(textarea)
    expect(textarea.disabled).toBe(false)
    pointer(window, 'pointermove', { clientY: 610 })
    pointer(window, 'pointerup', { clientY: 610 })
    if (mode === 'video') {
      const camera = screen.getByRole('button', { name: 'Переключить на заднюю камеру' })
      expect(pointer(camera, 'pointerdown').defaultPrevented).toBe(true)
      fireEvent.click(camera)
      await advance()
    }
    expect(pointer(button, 'pointerdown').defaultPrevented).toBe(true)
    fireEvent.click(button, { detail: 1 })
    await advance()
    expect(document.activeElement).toBe(textarea)
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
  })

  it.each(['voice', 'video'])('preserves the open keyboard when %s is canceled with the trash button', async (mode) => {
    await draw()
    if (mode === 'video') fireEvent.click(recordButton())
    const textarea = screen.getByPlaceholderText('Сообщение…') as HTMLTextAreaElement
    textarea.focus()
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 610 })
    pointer(window, 'pointerup', { clientY: 610 })
    const trash = screen.getByRole('button', { name: 'Отменить запись' })
    expect(pointer(trash, 'pointerdown').defaultPrevented).toBe(true)
    fireEvent.click(trash)
    await advance()
    expect(document.activeElement).toBe(textarea)
    expect(controls.uploadFile).not.toHaveBeenCalled()
  })

  it('does not focus the composer or open a closed keyboard when recording starts', async () => {
    await draw()
    const textarea = screen.getByPlaceholderText('Сообщение…')
    const down = pointer(recordButton(), 'pointerdown')
    expect(down.defaultPrevented).toBe(false)
    await advance(300)
    expect(document.activeElement).not.toBe(textarea)
    pointer(window, 'pointerup')
    await advance()
    expect(document.activeElement).not.toBe(textarea)
  })

  it.each(['voice', 'video'])('locks %s after swiping upward, suppresses the release click, then sends manually', async (mode) => {
    await draw()
    if (mode === 'video') fireEvent.click(recordButton())
    const button = recordButton()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 610 })
    pointer(window, 'pointerup', { clientY: 610 })
    fireEvent.click(button, { detail: 1 })
    await advance()
    expect(FakeMediaRecorder.instances[0].state).toBe('recording')
    expect(controls.uploadFile).not.toHaveBeenCalled()
    expect(button.title).toBe(mode === 'video' ? 'Отправить видеосообщение' : 'Отправить голосовое')
    pointer(button, 'pointerdown')
    pointer(window, 'pointerup')
    fireEvent.click(button, { detail: 1 })
    await advance()
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
    expect(recordButton().title).toMatch(mode === 'video' ? /^Видео:/ : /^Голосовое:/)
  })

  it('cancels a locked video at the trash without sending', async () => {
    await draw()
    fireEvent.click(recordButton())
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 610 })
    pointer(window, 'pointerup', { clientY: 610 })
    fireEvent.click(screen.getByRole('button', { name: 'Отменить запись' }))
    await advance()
    expect(controls.sendDm).not.toHaveBeenCalled()
    expect(controls.uploadFile).not.toHaveBeenCalled()
    expect(recordButton().title).toMatch(/^Видео:/)
  })

  it('switches cameras during video recording without resetting the recorder or timer', async () => {
    await draw()
    fireEvent.click(recordButton())
    pointer(recordButton(), 'pointerdown')
    await advance(2300)
    const camera = screen.getByRole('button', { name: 'Переключить на заднюю камеру' })
    pointer(camera, 'pointerdown', { pointerId: 2, isPrimary: false })
    pointer(window, 'pointerup', { pointerId: 2 })
    fireEvent.click(camera)
    await advance()
    expect(controls.switchCamera).toHaveBeenCalledTimes(1)
    expect(FakeMediaRecorder.instances).toHaveLength(1)
    expect(FakeMediaRecorder.instances[0].state).toBe('recording')
    expect(document.querySelector('.ms-circle-rec-time')?.textContent).toBe('0:02')
    expect(document.querySelector('.ms-circle-rec-preview')?.classList.contains('is-rear')).toBe(true)
    expect(screen.getByRole('button', { name: 'Переключить на переднюю камеру' })).toBeTruthy()
    controls.switchCamera.mockResolvedValueOnce('user')
    fireEvent.click(camera)
    await advance()
    expect(document.querySelector('.ms-circle-rec-preview')?.classList.contains('is-rear')).toBe(false)
    expect(controls.uploadFile).not.toHaveBeenCalled()
    pointer(window, 'pointerup')
    await advance()
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('handles a camera switch failure (restored: %s)', async (recovered) => {
    controls.switchCamera.mockRejectedValueOnce(new CircleCameraSwitchError(recovered))
    await draw()
    fireEvent.click(recordButton())
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    fireEvent.click(screen.getByRole('button', { name: 'Переключить на заднюю камеру' }))
    await advance()
    expect(controls.uploadFile).not.toHaveBeenCalled()
    expect(FakeMediaRecorder.instances[0].state).toBe(recovered ? 'recording' : 'inactive')
    expect(screen.getByText(recovered ? 'Не удалось переключить камеру — запись продолжается с прежней камерой' : 'Не удалось переключить камеру. Запись отменена — попробуйте ещё раз.')).toBeTruthy()
  })

  it('ends a locked video at the duration limit once', async () => {
    await draw()
    fireEvent.click(recordButton())
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientY: 610 })
    pointer(window, 'pointerup', { clientY: 610 })
    await advance(60_000)
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
    expect(recordButton().title).toMatch(/^Видео:/)
  })

  it('toggles microphone and camera on taps without opening either device', async () => {
    await draw()
    const button = recordButton()
    pointer(button, 'pointerdown')
    pointer(window, 'pointerup')
    fireEvent.click(button, { detail: 1 })
    expect(recordButton().title).toMatch(/^Видео:/)
    fireEvent.click(recordButton(), { detail: 0 })
    expect(recordButton().title).toMatch(/^Голосовое:/)
    expect(controls.getUserMedia).not.toHaveBeenCalled()
  })

  it.each(['voice', 'video'])('records %s on hold and uploads it once on release', async (mode) => {
    const { stream, stop } = createStream()
    controls.getUserMedia.mockResolvedValue(stream)
    await draw()
    if (mode === 'video') fireEvent.click(recordButton())
    const button = recordButton()
    const textarea = screen.getByPlaceholderText('Сообщение…')
    const history = document.querySelector('.ms-scrollwrap')
    pointer(button, 'pointerdown')
    await advance(300)
    expect(controls.getUserMedia).toHaveBeenCalledTimes(1)
    expect(controls.getUserMedia.mock.calls[0][0].audio).toBe(true)
    expect(!!controls.getUserMedia.mock.calls[0][0].video).toBe(mode === 'video')
    expect(screen.getByRole('button', { name: 'Отменить запись' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Отпустите, чтобы отправить · Доведите до корзины для отмены' })).toBe(button)
    expect(screen.getByPlaceholderText('Сообщение…')).toBe(textarea)
    expect(document.querySelector('.ms-scrollwrap')).toBe(history)
    const recordingView = screen.getByRole('group', { name: mode === 'video' ? 'Запись видеосообщения' : 'Запись голосового' })
    if (mode === 'voice') {
      expect(recordingView.closest('.ms-comp-field')).toBe(textarea.parentElement)
      expect(recordingView.querySelector('.ms-rec-time')?.textContent).toBe('0:00')
      expect(document.querySelector('.ms-mobile-recording .ms-rec-info')).toBeNull()
      expect(document.querySelector('.ms-circle-rec-preview')).toBeNull()
    } else {
      expect(recordingView.closest('.ms-mobile-recording')).toBe(recordingView)
      expect(recordingView.querySelector('.ms-circle-rec-preview')).toBeTruthy()
      expect(document.querySelector('.ms-record-voice')).toBeNull()
    }
    pointer(window, 'pointerup')
    await advance()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
    expect(controls.uploadFile.mock.calls[0][0].type).toMatch(mode === 'video' ? /^video\// : /^audio\//)
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
    expect(recordButton().title).toMatch(mode === 'video' ? /^Видео:/ : /^Голосовое:/)
  })

  it.each(['voice', 'video'])('releases a late %s permission result without recording or uploading', async (mode) => {
    const { stream, stop } = createStream()
    let resolve!: (stream: MediaStream) => void
    controls.getUserMedia.mockImplementation(() => new Promise<MediaStream>((finish) => { resolve = finish }))
    await draw()
    if (mode === 'video') fireEvent.click(recordButton())
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    pointer(window, 'pointerup')
    await act(async () => { resolve(stream) })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(FakeMediaRecorder.instances).toHaveLength(0)
    expect(controls.uploadFile).not.toHaveBeenCalled()
    expect(controls.sendDm).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Отменить запись' })).toBeNull()
  })

  it.each(['voice', 'video'])('discards %s only after reaching the trash and releasing', async (mode) => {
    const { stream, stop } = createStream()
    controls.getUserMedia.mockResolvedValue(stream)
    await draw()
    if (mode === 'video') fireEvent.click(recordButton())
    const button = recordButton()
    pointer(button, 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 150 })
    expect(FakeMediaRecorder.instances[0].state).toBe('recording')
    expect(button.closest('.ms-comp-row')?.classList.contains('is-cancel-ready')).toBe(false)
    expect(button.parentElement?.style.transform).toBe('translateX(-150px)')
    pointer(window, 'pointermove', { clientX: 33 })
    expect(button.closest('.ms-comp-row')?.classList.contains('is-cancel-ready')).toBe(true)
    expect(button.title).toBe('Отпустите для отмены')
    expect(FakeMediaRecorder.instances[0].state).toBe('recording')
    const clientY = mode === 'voice' ? 640 : 760
    pointer(window, 'pointermove', { clientX: 33, clientY })
    expect(button.closest('.ms-comp-row')?.classList.contains('is-cancel-ready')).toBe(true)
    expect(button.title).toBe('Отпустите для отмены')
    expect(button.parentElement?.style.transform).toBe('translateX(-267px)')
    pointer(window, 'pointerup', { clientX: 33, clientY })
    await advance()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(controls.uploadFile).not.toHaveBeenCalled()
    expect(controls.sendDm).not.toHaveBeenCalled()
    expect(recordButton().title).toMatch(mode === 'video' ? /^Видео:/ : /^Голосовое:/)
    expect(button.parentElement?.style.transform).toBe('')
  })

  it('sends after a short swipe that ends before reaching the trash', async () => {
    await draw()
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    pointer(window, 'pointermove', { clientX: 200 })
    pointer(window, 'pointerup', { clientX: 200 })
    await advance()
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
  })

  it('discards a recording when leaving the chat', async () => {
    const { stream, stop } = createStream()
    controls.getUserMedia.mockResolvedValue(stream)
    const view = await draw()
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    view.unmount()
    await advance()
    expect(stop).toHaveBeenCalled()
    expect(controls.uploadFile).not.toHaveBeenCalled()
    expect(controls.sendDm).not.toHaveBeenCalled()
  })

  it('does not start a pending recording after switching to another chat', async () => {
    const { stream, stop } = createStream()
    let resolve!: (stream: MediaStream) => void
    controls.getUserMedia.mockImplementation(() => new Promise<MediaStream>((finish) => { resolve = finish }))
    const view = await draw()
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    controls.userId = 'u3'
    view.rerender(<MemoryRouter><DmPage /></MemoryRouter>)
    await act(async () => { resolve(stream) })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(FakeMediaRecorder.instances).toHaveLength(0)
    expect(controls.sendDm).not.toHaveBeenCalled()
  })

  it('stops at the video duration limit without sending again on release', async () => {
    await draw()
    fireEvent.click(recordButton())
    pointer(recordButton(), 'pointerdown')
    await advance(300)
    await advance(60_000)
    pointer(window, 'pointerup')
    await advance()
    expect(controls.uploadFile).toHaveBeenCalledTimes(1)
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
  })

  it('keeps the text send button working without requesting recording', async () => {
    await draw()
    fireEvent.change(screen.getByPlaceholderText('Сообщение…'), { target: { value: 'Привет' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))
    await advance()
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
    expect(controls.sendDm.mock.calls[0][1]).toBe('Привет')
    expect(controls.getUserMedia).not.toHaveBeenCalled()
  })

  it('preserves a draft typed during recording without moving to text sending', async () => {
    await draw()
    const button = recordButton()
    const textarea = screen.getByPlaceholderText('Сообщение…')
    pointer(button, 'pointerdown')
    await advance(300)
    fireEvent.change(textarea, { target: { value: 'Черновик' } })
    fireEvent.submit(button.closest('form')!)
    expect(controls.sendDm).not.toHaveBeenCalled()
    expect(button.type).toBe('button')
    pointer(window, 'pointerup')
    await advance()
    fireEvent.click(button, { detail: 1 })
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
    expect((textarea as HTMLTextAreaElement).value).toBe('Черновик')
  })

  it('keeps desktop click-to-record and manual sending', async () => {
    controls.isMobile = false
    await draw()
    fireEvent.click(screen.getByRole('button', { name: 'Записать голосовое (правый клик — видео)' }))
    await advance()
    pointer(window, 'pointerup')
    expect(controls.uploadFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Отправить голосовое' }))
    await advance()
    expect(controls.sendDm).toHaveBeenCalledTimes(1)
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Записать голосовое (правый клик — видео)' }))
    expect(screen.getByRole('button', { name: 'Записать видео (правый клик — голосовое)' })).toBeTruthy()
  })
})

// Дыра из аудита: вложение в секретном чате шифровалось только при status ===
// 'active', а иначе уходило на сервер открытым текстом — при этом сообщение потом
// отклонялось, и пользователь не знал, что файл уже лежит на сервере.
describe('secret DM attachments', () => {
  const screenshot = () => new File(['screenshot'], 'image.png', { type: 'image/png' })
  const paste = () =>
    fireEvent.paste(screen.getByPlaceholderText('Сообщение…'), {
      clipboardData: { files: [screenshot()], items: [] },
    })

  it('does not upload a pasted file while secret keys are not active', async () => {
    controls.secretStatus = 'peer-not-ready'
    const { container } = await draw('/messages/u2?thread=secret')
    paste()
    await advance()
    expect(controls.encryptFile).not.toHaveBeenCalled()
    expect(controls.uploadFile).not.toHaveBeenCalled()
    // Текст тот же, что в баннере статуса, поэтому смотрим именно блок ошибки загрузки.
    expect(container.querySelector('.ms-attach-err')?.textContent).toBe(
      'Секретный чат недоступен: у собеседника нет ключа сквозного шифрования.'
    )
  })

  it('encrypts the file before upload when secret keys are active', async () => {
    controls.secretStatus = 'active'
    await draw('/messages/u2?thread=secret')
    paste()
    await advance()
    expect(controls.encryptFile).toHaveBeenCalledTimes(1)
    const uploaded = controls.uploadFile.mock.calls[0][0] as File
    expect(uploaded.name).toBe('image.png')
    // На сервер ушёл шифроблоб, а не исходные байты файла.
    expect(await uploaded.text()).toBe('encrypted-media')
  })
})

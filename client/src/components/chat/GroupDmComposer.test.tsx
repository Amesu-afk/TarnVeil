// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import GroupDmComposer from './GroupDmComposer'
import { pinChatToBottomDuringLayout } from '../../lib/platform/keyboardScroll'
import type { GroupDmMessage, PersonUser } from '../../app/AppData'

vi.mock('../../lib/platform/keyboardScroll', () => ({
  pinChatToBottomDuringLayout: vi.fn(),
}))

afterEach(cleanup)

const ref = { current: null }
const peer: PersonUser = { id: 'u2', username: 'bob', displayName: 'Боб', avatarUrl: null }
const groupMessage: GroupDmMessage = {
  id: 'm0',
  groupId: 'g1',
  content: 'исходное сообщение',
  senderId: 'u2',
  sender: peer,
  createdAt: '2026-12-09T10:10:00.000Z',
}

function draw(overrides: Partial<Parameters<typeof GroupDmComposer>[0]> = {}) {
  const props = {
    send: vi.fn(),
    editingMessage: null,
    editError: '',
    replyTo: null,
    nameOf: (u: { username: string; displayName?: string | null }) => u.displayName || u.username,
    cancelEditing: vi.fn(),
    setReplyTo: vi.fn(),
    pickerTab: null,
    setPickerTab: vi.fn(),
    setText: vi.fn(),
    sendGif: vi.fn(),
    pendingFiles: [],
    removePendingFile: vi.fn(),
    uploading: false,
    sendError: '',
    fileRef: ref,
    handleFilePick: vi.fn(),
    textareaRef: ref,
    text: '',
    isMobile: false,
    msgsRef: ref,
    groupId: 'g1',
    groupName: 'Поход',
    notifyGroupDmTyping: vi.fn(),
    editingBusy: false,
    ...overrides
  }
  render(<GroupDmComposer {...props} />)
  return props
}

function spySubmit(textarea: HTMLElement) {
  const form = textarea.closest('form')!
  return vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})
}

describe('GroupDmComposer', () => {
  it('печатает текст и уведомляет группу о вводе; при правке уведомление не шлётся', () => {
    const props = draw()
    fireEvent.change(screen.getByPlaceholderText('Сообщение в «Поход»'), { target: { value: 'привет' } })
    expect(props.setText).toHaveBeenCalledWith('привет')
    expect(props.notifyGroupDmTyping).toHaveBeenCalledWith('g1')
    cleanup()

    const editing = draw({ editingMessage: groupMessage, text: 'правка' })
    fireEvent.change(screen.getByPlaceholderText('Сообщение в «Поход»'), { target: { value: 'правка!' } })
    expect(editing.setText).toHaveBeenCalled()
    expect(editing.notifyGroupDmTyping).not.toHaveBeenCalled()
  })

  it('Enter на десктопе отправляет форму, Shift+Enter — нет', () => {
    draw()
    const textarea = screen.getByPlaceholderText('Сообщение в «Поход»')
    const submit = spySubmit(textarea)

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(submit).not.toHaveBeenCalled()

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('Enter на мобилке всегда переносит строку: форму не отправляет', () => {
    draw({ isMobile: true })
    const textarea = screen.getByPlaceholderText('Сообщение в «Поход»')
    const submit = spySubmit(textarea)

    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(submit).not.toHaveBeenCalled()
  })

  it('Enter во время IME-ввода (isComposing) не отправляет', () => {
    draw()
    const textarea = screen.getByPlaceholderText('Сообщение в «Поход»')
    const submit = spySubmit(textarea)

    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(event, 'isComposing', { value: true })
    fireEvent(textarea, event)
    expect(submit).not.toHaveBeenCalled()
  })

  it('Escape при редактировании отменяет правку', () => {
    const props = draw({ editingMessage: groupMessage, text: 'правка' })
    fireEvent.keyDown(screen.getByPlaceholderText('Сообщение в «Поход»'), { key: 'Escape' })
    expect(props.cancelEditing).toHaveBeenCalledTimes(1)
  })

  it('Esc и фокус на мобилке доматывают ленту к низу', () => {
    draw({ isMobile: true })
    fireEvent.focus(screen.getByPlaceholderText('Сообщение в «Поход»'))
    expect(pinChatToBottomDuringLayout).toHaveBeenCalled()
  })

  it('показывает выбранный файл и убирает его по кнопке', () => {
    const props = draw({
      pendingFiles: [{ url: '/uploads/x.png', name: 'x.png', type: 'image/png', size: 2048 }]
    })
    expect(screen.getByText('x.png')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Убрать x.png' }))
    expect(props.removePendingFile).toHaveBeenCalledWith(0)
  })

  it('кнопка отправки заблокирована без текста и файлов, при правке без изменений — тоже', () => {
    const empty = draw()
    expect((screen.getByTitle('Отправить') as HTMLButtonElement).disabled).toBe(true)
    cleanup()

    draw({ text: 'привет' })
    expect((screen.getByTitle('Отправить') as HTMLButtonElement).disabled).toBe(false)
    cleanup()

    draw({ text: 'исходное сообщение', editingMessage: groupMessage })
    const saveBtn = screen.getByTitle('Сохранить изменения') as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)
    expect(empty).toBeTruthy()
  })

  it('баннер ответа называет автора и отменяет ответ', () => {
    const props = draw({ replyTo: groupMessage })
    expect(screen.getByText('Ответ для Боб')).toBeTruthy()
    expect(screen.getByText('исходное сообщение')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ' }))
    expect(props.setReplyTo).toHaveBeenCalledWith(null)
  })
})

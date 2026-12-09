// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import CallChatComposer from './CallChatComposer'
import type { DMMessage, PersonUser } from '../app/AppData'

afterEach(cleanup)

const ref = { current: null }
const peer: PersonUser = { id: 'u2', username: 'bob', displayName: 'Боб', avatarUrl: null }
const replyMessage: DMMessage = {
  id: 'm0',
  content: 'исходное сообщение',
  createdAt: '2026-12-09T10:10:00.000Z',
  senderId: 'u2',
  sender: peer
}

function draw(overrides: Partial<Parameters<typeof CallChatComposer>[0]> = {}) {
  const props = {
    send: vi.fn(),
    fileInputRef: ref,
    handleFileSelect: vi.fn(),
    editingMessage: null,
    editError: '',
    replyTo: null,
    meId: 'u1',
    peerName: 'Боб',
    finishEditing: vi.fn(),
    onCancelReply: vi.fn(),
    pickerTab: null,
    setPickerTab: vi.fn(),
    setText: vi.fn(),
    sendGif: vi.fn(),
    clipboardFiles: [] as File[],
    onRemoveClipboardFile: vi.fn(),
    uploading: false,
    voiceSending: false,
    recording: false,
    recordSeconds: 0,
    cancelRecording: vi.fn(),
    sendRecording: vi.fn(),
    startRecording: vi.fn(),
    canSubmit: false,
    editingBusy: false,
    multiline: false,
    textareaRef: ref,
    text: '',
    open: true,
    ...overrides
  }
  render(<CallChatComposer {...props} />)
  return props
}

describe('CallChatComposer', () => {
  it('печатает текст; Enter отправляет, Shift+Enter — нет', () => {
    const props = draw()
    const textarea = screen.getByPlaceholderText('Написать сообщение…')
    fireEvent.change(textarea, { target: { value: 'привет' } })
    expect(props.setText).toHaveBeenCalledWith('привет')

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    expect(props.send).not.toHaveBeenCalled()
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(props.send).toHaveBeenCalledTimes(1)
  })

  it('Esc отменяет правку и ответ', () => {
    const editing = draw({
      editingMessage: replyMessage,
      text: 'правка'
    })
    fireEvent.keyDown(screen.getByPlaceholderText('Измените сообщение…'), { key: 'Escape' })
    expect(editing.finishEditing).toHaveBeenCalledTimes(1)
    cleanup()

    const replying = draw({ replyTo: replyMessage })
    fireEvent.keyDown(screen.getByPlaceholderText('Написать сообщение…'), { key: 'Escape' })
    expect(replying.onCancelReply).toHaveBeenCalledTimes(1)
  })

  it('показывает файл из буфера и убирает его по кнопке', () => {
    const props = draw({ clipboardFiles: [new File(['x'], 'скриншот.png', { type: 'image/png' })], canSubmit: true })
    expect(screen.getByText('скриншот.png')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Убрать скриншот.png' }))
    expect(props.onRemoveClipboardFile).toHaveBeenCalledWith(0)
  })

  it('баннер ответа называет собеседника, отмена уходит в панель', () => {
    const props = draw({ replyTo: replyMessage })
    expect(screen.getByText('Ответ для Боб')).toBeTruthy()
    expect(screen.getByText('исходное сообщение')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Отменить ответ' }))
    expect(props.onCancelReply).toHaveBeenCalledTimes(1)
  })

  it('при записи показывает бар с временем и кнопками отмены/отправки', () => {
    const props = draw({ recording: true, recordSeconds: 75 })
    expect(screen.getByText(/1:15/)).toBeTruthy()
    fireEvent.click(screen.getByTitle('Отменить запись'))
    expect(props.cancelRecording).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTitle('Отправить голосовое'))
    expect(props.sendRecording).toHaveBeenCalledTimes(1)
  })

  it('без текста кнопка — микрофон и зовёт startRecording, с текстом — submit', () => {
    const props = draw()
    fireEvent.click(screen.getByTitle('Записать голосовое'))
    expect(props.startRecording).toHaveBeenCalledTimes(1)
    cleanup()

    draw({ canSubmit: true, text: 'привет' })
    const sendBtn = screen.getByTitle('Отправить') as HTMLButtonElement
    expect(sendBtn.type).toBe('submit')
  })
})

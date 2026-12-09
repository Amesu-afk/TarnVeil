// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import DmComposer from './DmComposer'

vi.mock('../RecordWave', () => ({ default: () => null }))

afterEach(cleanup)

const ref = { current: null }

function draw(overrides: Partial<Parameters<typeof DmComposer>[0]> = {}) {
  const props = {
    send: vi.fn(),
    fileInputRef: ref,
    handleFilePick: vi.fn(),
    editingMessage: null,
    editError: '',
    replyTo: null,
    nameOf: (u: { username: string; displayName?: string | null }) => u.displayName || u.username,
    peer: { id: 'u2', username: 'anna', displayName: 'Анна' },
    cancelEditing: vi.fn(),
    setReplyTo: vi.fn(),
    pickerTab: null,
    setPickerTab: vi.fn(),
    setText: vi.fn(),
    sendGif: vi.fn(),
    pendingFiles: [],
    removePendingFile: vi.fn(),
    uploading: false,
    uploadError: '',
    sendError: '',
    voiceSending: false,
    circleSending: false,
    mobileRecording: false,
    recording: false,
    circleRecording: false,
    circleCameraFacing: 'user' as const,
    circlePreviewRef: ref,
    recordSeconds: 0,
    recordGesture: {
      holding: false,
      locked: false,
      lockProgress: 0,
      dragOffset: 0,
      dragProgress: 0,
      cancelReady: false,
      onPointerDown: vi.fn(),
      onClick: vi.fn(() => true)
    },
    cancelRecording: vi.fn(),
    sendRecording: vi.fn(),
    isMobile: false,
    canSwitchCamera: false,
    circleCameraSwitching: false,
    switchCircleCamera: vi.fn(async () => {}),
    recordCancelRef: ref,
    keyChangeBlocksSend: false,
    multiline: false,
    textareaRef: ref,
    text: '',
    msgsRef: ref,
    notifyDmTyping: vi.fn(),
    userId: 'u2',
    thread: 'main' as const,
    submit: vi.fn(),
    recStreamRef: ref,
    sendBtnRef: ref,
    canSubmitMessage: false,
    editingBusy: false,
    threadE2eStatus: 'active' as const,
    recordMode: 'mic' as const,
    setRecordMode: vi.fn(),
    startRecording: vi.fn(async () => true),
    startCircleRecording: vi.fn(async () => true),
    ...overrides
  }
  render(<DmComposer {...props} />)
  return props
}

describe('DmComposer', () => {
  it('печатает текст и уведомляет собеседника о вводе', () => {
    const props = draw()
    fireEvent.change(screen.getByPlaceholderText('Сообщение для Анна'), { target: { value: 'привет' } })
    expect(props.setText).toHaveBeenCalled()
    expect(props.notifyDmTyping).toHaveBeenCalledWith('u2', 'main')
  })

  it('показывает выбранный файл и убирает его по кнопке', () => {
    const props = draw({
      pendingFiles: [{
        attachment: { url: '/uploads/photo.png', name: 'фото.png', type: 'image/png', size: 2048 },
        fileKey: null,
        previewUrl: null
      }]
    })
    expect(screen.getByText('фото.png')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Убрать фото.png' }))
    expect(props.removePendingFile).toHaveBeenCalledWith(0)
  })

  it('на мобильной записи показывает подсказку жеста', () => {
    draw({ isMobile: true, mobileRecording: true, recording: true })
    expect(screen.getByText('Отпустите, чтобы отправить')).toBeTruthy()
  })
})

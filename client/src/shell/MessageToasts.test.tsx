// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MessageToasts from './MessageToasts'
import type { MessageToast } from '../app/AppData'

// Плашка «пришло сообщение»: показать текст и дать ответить, не бросая того, чем занят.
// Главное здесь — что ответ действительно уходит, а неудача не остаётся незамеченной:
// молчаливый отказ хуже отсутствия кнопки, человек уверен, что ответил.

const peer = { id: 'u1', username: 'anna', displayName: null, avatarUrl: null }
const toast: MessageToast = {
  id: 'm1',
  user: peer,
  text: 'Привет! Ты сегодня свободен вечером?',
  attachment: '',
  at: new Date('2026-08-09T12:00:00Z').toISOString(),
  thread: 'main',
}
// То же сообщение, но из секретного потока: плашка показывает вместо текста замок,
// и ответ обязан уйти зашифрованным в секретный поток, а не открытым текстом в main.
const secretToast: MessageToast = { ...toast, id: 'm2', text: '🔒 Новое сообщение', thread: 'secret' }

const sendDm = vi.fn()
const markDmRead = vi.fn()
const dismissMessageToast = vi.fn()
const navigate = vi.fn()
const setCallExpanded = vi.fn()
const setCallChatOpen = vi.fn()
// Звонок настраивается по тесту: с кем говорим и раскрыт ли экран звонка.
const voice: { callPeer: { id: string } | null; callExpanded: boolean } = { callPeer: null, callExpanded: false }
let toasts: MessageToast[] = []

vi.mock('../app/AppData', () => ({
  useAppData: () => ({
    messageToasts: toasts,
    dismissMessageToast,
    sendDm,
    markDmRead,
    nameOf: (u: { username: string }) => u.username,
  }),
}))
vi.mock('../app/VoiceProvider', () => ({
  useVoiceCtx: () => ({ ...voice, setCallExpanded, setCallChatOpen }),
}))
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => navigate }
})

function show() {
  return render(
    <MemoryRouter>
      <MessageToasts />
    </MemoryRouter>
  )
}

beforeEach(() => {
  toasts = [toast]
  sendDm.mockReset().mockResolvedValue({})
  markDmRead.mockReset()
  dismissMessageToast.mockReset()
  navigate.mockReset()
  setCallExpanded.mockReset()
  setCallChatOpen.mockReset()
  voice.callPeer = null
  voice.callExpanded = false
})
afterEach(cleanup)

describe('плашка «пришло сообщение»', () => {
  it('показывает, кто написал и что', () => {
    show()
    expect(screen.getByText('anna')).toBeTruthy()
    expect(screen.getByText('Привет! Ты сегодня свободен вечером?')).toBeTruthy()
  })

  it('без сообщений не занимает место на экране', () => {
    toasts = []
    const { container } = show()
    expect(container.firstChild).toBeNull()
  })

  it('быстрый ответ уходит собеседнику', async () => {
    show()
    fireEvent.change(screen.getByPlaceholderText('Ответить…'), { target: { value: 'Да, после семи' } })
    fireEvent.click(screen.getByLabelText('Отправить'))

    await waitFor(() =>
      expect(sendDm).toHaveBeenCalledWith(peer, 'Да, после семи', undefined, undefined, undefined, undefined, 'main')
    )
    // Ответил — значит прочитал: оставлять диалог непрочитанным после этого странно
    await waitFor(() => expect(markDmRead).toHaveBeenCalledWith('u1', 'main'))
    expect(await screen.findByText('Ответ отправлен')).toBeTruthy()
  })

  it('ответ на СЕКРЕТНОЕ сообщение уходит в секретный поток, а не открытым текстом', async () => {
    toasts = [secretToast]
    show()
    fireEvent.change(screen.getByPlaceholderText('Ответить…'), { target: { value: 'Секретный ответ' } })
    fireEvent.click(screen.getByLabelText('Отправить'))

    // Тот самый баг аудита: sendDm без thread молча падал в 'main' — реплика
    // из плашки секретного чата ложилась на сервер читаемой.
    await waitFor(() =>
      expect(sendDm).toHaveBeenCalledWith(peer, 'Секретный ответ', undefined, undefined, undefined, undefined, 'secret')
    )
    await waitFor(() => expect(markDmRead).toHaveBeenCalledWith('u1', 'secret'))
    expect(await screen.findByText('Ответ отправлен')).toBeTruthy()
  })

  it('плашка секретного сообщения открывает секретный поток', () => {
    toasts = [secretToast]
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(navigate).toHaveBeenCalledWith('/messages/u1?thread=secret')
    expect(markDmRead).toHaveBeenCalledWith('u1', 'secret')
  })

  it('пустой ответ отправить нельзя', () => {
    show()
    expect(screen.getByLabelText('Отправить').hasAttribute('disabled')).toBe(true)
  })

  it('неудачная отправка видна, а набранный текст остаётся', async () => {
    sendDm.mockRejectedValue(new Error('Нет соединения с сервером'))
    show()
    const input = screen.getByPlaceholderText('Ответить…') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Ответ' } })
    fireEvent.click(screen.getByLabelText('Отправить'))

    expect(await screen.findByText('Нет соединения с сервером')).toBeTruthy()
    expect(input.value).toBe('Ответ') // набирать заново не придётся
    expect(markDmRead).not.toHaveBeenCalled()
  })

  it('«отметить прочитанным» гасит непрочитанное, не открывая переписку', () => {
    show()
    fireEvent.click(screen.getByText('Отметить прочитанным'))
    expect(markDmRead).toHaveBeenCalledWith('u1', 'main')
    expect(navigate).not.toHaveBeenCalled()
  })

  // Звонок во весь экран сворачивается сам только при СМЕНЕ маршрута, а плашка часто
  // ведёт в диалог, на котором приложение и так стоит — просто спрятанный за звонком.
  // Тогда нажатие не давало ничего: маршрут прежний, звонок на месте, чат не видно.
  it('нажатие на плашку сворачивает полноэкранный звонок, а не только меняет маршрут', () => {
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(setCallExpanded).toHaveBeenCalledWith(false)
  })

  // Написал тот, с кем сейчас говоришь: его переписка есть прямо в звонке, и ронять
  // ради неё экран звонка незачем — разговор продолжается.
  it('сообщение от собеседника по звонку открывает чат ЗВОНКА, не уводя со звонка', () => {
    voice.callPeer = { id: 'u1' }
    voice.callExpanded = true
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(setCallChatOpen).toHaveBeenCalledWith(true)
    expect(navigate).not.toHaveBeenCalled()
    expect(setCallExpanded).not.toHaveBeenCalled()
  })

  it('сообщение от постороннего в звонке ведёт в обычную переписку', () => {
    voice.callPeer = { id: 'someone-else' }
    voice.callExpanded = true
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(setCallChatOpen).not.toHaveBeenCalled()
    expect(setCallExpanded).toHaveBeenCalledWith(false)
    expect(navigate).toHaveBeenCalledWith('/messages/u1')
  })

  // Свёрнутый до плашки звонок человек убрал сам — разворачивать его во весь экран
  // из-за сообщения не надо, даже если пишет собеседник.
  it('при свёрнутом звонке даже собеседник ведёт в обычную переписку', () => {
    voice.callPeer = { id: 'u1' }
    voice.callExpanded = false
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(setCallChatOpen).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith('/messages/u1')
  })

  it('нажатие на саму плашку открывает переписку', () => {
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(navigate).toHaveBeenCalledWith('/messages/u1')
    expect(markDmRead).toHaveBeenCalledWith('u1', 'main')
  })
})

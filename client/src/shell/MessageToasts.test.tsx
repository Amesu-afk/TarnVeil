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
}

const sendDm = vi.fn()
const markDmRead = vi.fn()
const dismissMessageToast = vi.fn()
const navigate = vi.fn()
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

    await waitFor(() => expect(sendDm).toHaveBeenCalledWith(peer, 'Да, после семи'))
    // Ответил — значит прочитал: оставлять диалог непрочитанным после этого странно
    await waitFor(() => expect(markDmRead).toHaveBeenCalledWith('u1'))
    expect(await screen.findByText('Ответ отправлен')).toBeTruthy()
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
    expect(markDmRead).toHaveBeenCalledWith('u1')
    expect(navigate).not.toHaveBeenCalled()
  })

  it('нажатие на саму плашку открывает переписку', () => {
    show()
    fireEvent.click(screen.getByTitle('Открыть переписку'))
    expect(navigate).toHaveBeenCalledWith('/messages/u1')
    expect(markDmRead).toHaveBeenCalledWith('u1')
  })
})

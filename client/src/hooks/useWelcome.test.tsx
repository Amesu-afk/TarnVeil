// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { useIsNewcomer } from './useWelcome'

// Кому достаётся экран первого входа. Условие короткое, но оно решает, увидит ли
// человек свою главную или полноэкранное «Добро пожаловать» — а промах здесь
// задевает сразу всех: колонка welcomeCompletedAt заводится пустой, и без
// заполнения для уже существующих аккаунтов новичками становятся поголовно все
// (чинится миграцией 20260807130000_backfill_welcome_completed_at).

let mockUser: { id: string; username: string; welcomeCompletedAt?: string | null } = {
  id: 'user-1',
  username: 'alice',
}
let mockDataReady = true
let mockServers: unknown[] = []
let mockConversations: unknown[] = []
const onUserUpdate = vi.fn()
const completeWelcome = vi.fn(async (_token: string) => ({
  welcomeCompletedAt: '2026-08-07T10:00:00.000Z',
}))

vi.mock('../app/AppContext', () => ({
  useAppCtx: () => ({ user: mockUser, token: 'test-token', onUserUpdate }),
}))

vi.mock('../app/AppData', () => ({
  useAppData: () => ({
    dataReady: mockDataReady,
    servers: mockServers,
    conversations: mockConversations,
  }),
}))

vi.mock('../lib/net/api', () => ({ api: { completeWelcome: (token: string) => completeWelcome(token) } }))

function Probe() {
  return <span data-testid="verdict">{useIsNewcomer() ? 'новичок' : 'обычная главная'}</span>
}

const verdict = () => screen.getByTestId('verdict').textContent

describe('кому показывается экран первого входа', () => {
  beforeEach(async () => {
    // Решение заморожено на жизнь вкладки в модульной переменной — разводим тесты
    // по разным пользователям, чтобы каждый начинал с чистого листа.
    mockUser = { id: `user-${Math.random().toString(36).slice(2)}`, username: 'alice' }
    mockDataReady = true
    mockServers = []
    mockConversations = []
    onUserUpdate.mockClear()
    completeWelcome.mockClear()
  })
  afterEach(cleanup)

  it('только что зарегистрировавшийся — новичок', () => {
    mockUser.welcomeCompletedAt = null
    render(<Probe />)
    expect(verdict()).toBe('новичок')
    expect(completeWelcome).not.toHaveBeenCalled()
  })

  it('прошедший знакомство больше его не видит', () => {
    mockUser.welcomeCompletedAt = '2026-08-07T10:00:00.000Z'
    render(<Probe />)
    expect(verdict()).toBe('обычная главная')
  })

  it('давний аккаунт с проставленной датой регистрации — не новичок', () => {
    // Ровно то, что делает миграция-заполнение: отметка = дата регистрации.
    // Если бы она не отработала, человек с двухлетней историей получил бы
    // предложение вступить в первое сообщество.
    mockUser.welcomeCompletedAt = '2024-06-01T12:00:00.000Z'
    render(<Probe />)
    expect(verdict()).toBe('обычная главная')
  })

  it('пока списки не загрузились — экран не мигает', () => {
    // До первой загрузки все счётчики нулевые, и шаги знакомства показали бы
    // ложное «ничего не сделано» даже обжившемуся человеку.
    mockUser.welcomeCompletedAt = null
    mockDataReady = false
    render(<Probe />)
    expect(verdict()).toBe('обычная главная')
  })

  it('поле отсутствует целиком (ответ сервера старой версии) — новичок', () => {
    delete mockUser.welcomeCompletedAt
    render(<Probe />)
    expect(verdict()).toBe('новичок')
  })

  it('пришёл, а сообщество уже есть — знакомство закрывается само', async () => {
    // Иначе человек, который вступил и переписывается неделю, всё это время видел бы
    // вместо своей главной «Добро пожаловать» с уже проставленными галочками.
    mockServers = [{ id: 'server-1' }]
    render(<Probe />)
    expect(verdict()).toBe('обычная главная')
    await waitFor(() => expect(completeWelcome).toHaveBeenCalledTimes(1))
    expect(onUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ welcomeCompletedAt: '2026-08-07T10:00:00.000Z' }),
    )
  })

  it('одного начатого диалога тоже достаточно', async () => {
    mockConversations = [{ id: 'dm-1' }]
    render(<Probe />)
    expect(verdict()).toBe('обычная главная')
    await waitFor(() => expect(completeWelcome).toHaveBeenCalledTimes(1))
  })

  it('вступивший ПРЯМО СЕЙЧАС досматривает знакомство до конца сессии', async () => {
    const { rerender } = render(<Probe />)
    expect(verdict()).toBe('новичок')

    // Клик «Вступить» пополняет список сообществ — экран не должен исчезнуть
    // из-под рук на том же шаге, который человек только что нажал.
    mockServers = [{ id: 'server-1' }]
    rerender(<Probe />)
    expect(verdict()).toBe('новичок')
    expect(completeWelcome).not.toHaveBeenCalled()
  })

  it('двое спрашивающих не отправляют завершение дважды', async () => {
    // Ответ спрашивают и главная, и гостевая плашка.
    mockServers = [{ id: 'server-1' }]
    render(
      <>
        <Probe />
        <Probe />
      </>,
    )
    await waitFor(() => expect(completeWelcome).toHaveBeenCalledTimes(1))
  })
})

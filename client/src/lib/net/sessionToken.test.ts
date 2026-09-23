// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adoptRenewedToken, currentToken, onTokenRenewed, resetSessionTokenForTests } from './sessionToken'

describe('продление сессии на клиенте', () => {
  beforeEach(() => {
    resetSessionTokenForTests()
    localStorage.setItem('token', 'old')
  })
  afterEach(() => localStorage.clear())

  it('без продления отправляется тот же токен', () => {
    expect(currentToken('old')).toBe('old')
  })

  it('продлённый токен сохраняется и подставляется вместо старого', () => {
    adoptRenewedToken('old', 'new')
    expect(localStorage.getItem('token')).toBe('new')
    expect(currentToken('old')).toBe('new')
    expect(currentToken('new')).toBe('new')
  })

  it('цепочка продлений ведёт от самого первого токена к последнему', () => {
    adoptRenewedToken('old', 'second')
    // Вызывающий так и держит самый первый токен — запрос ушёл уже с «second»
    adoptRenewedToken('old', 'third')
    expect(currentToken('old')).toBe('third')
    expect(currentToken('second')).toBe('third')
    expect(localStorage.getItem('token')).toBe('third')
  })

  it('не трогает чужой вход: пока шёл запрос, в хранилище уже другой аккаунт', () => {
    localStorage.setItem('token', 'someone-else')
    adoptRenewedToken('old', 'new')
    expect(localStorage.getItem('token')).toBe('someone-else')
    expect(currentToken('old')).toBe('old')
  })

  it('не воскрешает сессию после выхода', () => {
    localStorage.removeItem('token')
    adoptRenewedToken('old', 'new')
    expect(localStorage.getItem('token')).toBeNull()
  })

  it('ответ без продления ничего не меняет', () => {
    const listener = vi.fn()
    onTokenRenewed(listener)
    adoptRenewedToken('old', undefined)
    expect(listener).not.toHaveBeenCalled()
    expect(localStorage.getItem('token')).toBe('old')
  })

  it('сообщает подписчикам о новом токене', () => {
    const listener = vi.fn()
    onTokenRenewed(listener)
    adoptRenewedToken('old', 'new')
    expect(listener).toHaveBeenCalledWith('new')
  })
})

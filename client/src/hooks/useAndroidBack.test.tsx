// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  native: true,
  backHandlers: [] as Array<() => void>,
  minimizeApp: vi.fn(async () => {})
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => mocks.native }
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (_event: string, handler: () => void) => {
      mocks.backHandlers.push(handler)
      return { remove: async () => {} }
    }),
    minimizeApp: mocks.minimizeApp
  }
}))

import { useAndroidBack } from './useAndroidBack'

beforeEach(() => {
  mocks.backHandlers.length = 0
  mocks.minimizeApp.mockClear()
  mocks.native = true
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('аппаратная кнопка «Назад»', () => {
  it('на веб-платформе не подписывается', async () => {
    mocks.native = false
    renderHook(() => useAndroidBack())
    await Promise.resolve()
    expect(mocks.backHandlers).toHaveLength(0)
  })

  it('закрывает верхний слой через Escape, а не выходит из приложения', async () => {
    renderHook(() => useAndroidBack())
    await waitFor(() => expect(mocks.backHandlers).toHaveLength(1))
    const overlay = document.createElement('div')
    overlay.className = 'ui-modal-overlay'
    document.body.appendChild(overlay)
    const onKey = vi.fn()
    document.addEventListener('keydown', onKey)
    mocks.backHandlers[0]()
    expect(onKey).toHaveBeenCalledTimes(1)
    expect((onKey.mock.calls[0][0] as KeyboardEvent).key).toBe('Escape')
    expect(mocks.minimizeApp).not.toHaveBeenCalled()
    document.removeEventListener('keydown', onKey)
  })

  it('без открытых слоёв уходит на шаг назад по истории', async () => {
    window.history.pushState({}, '', '#/friends')
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    renderHook(() => useAndroidBack())
    await waitFor(() => expect(mocks.backHandlers).toHaveLength(1))
    mocks.backHandlers[0]()
    expect(back).toHaveBeenCalledTimes(1)
    expect(mocks.minimizeApp).not.toHaveBeenCalled()
    back.mockRestore()
  })
})

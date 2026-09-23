// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isChunkLoadError, reloadForNewBuild } from './staleBuild'

describe('вкладка, пережившая выкат', () => {
  const reload = vi.fn()

  beforeEach(() => {
    sessionStorage.clear()
    reload.mockReset()
    vi.stubGlobal('location', { ...window.location, reload })
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    'Failed to fetch dynamically imported module: https://tarnveil.ru/assets/DmPage-abc.js',
    'error loading dynamically imported module: https://tarnveil.ru/assets/DmPage-abc.js',
    'Importing a module script failed.',
    'Unable to preload CSS for /assets/DmPage-abc.css',
  ])('узнаёт потерянный файл страницы: %s', (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true)
  })

  it('обычную ошибку интерфейса за потерянный файл не принимает', () => {
    expect(isChunkLoadError(new Error("Cannot read properties of undefined (reading 'id')"))).toBe(false)
    expect(isChunkLoadError(null)).toBe(false)
  })

  it('перезагружает страницу на новую сборку', () => {
    expect(reloadForNewBuild(1_000_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('не зацикливается, если и после перезагрузки файл не грузится', () => {
    reloadForNewBuild(1_000_000)
    expect(reloadForNewBuild(1_000_000 + 5_000)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('через минуту снова разрешает перезагрузку — это уже следующий выкат', () => {
    reloadForNewBuild(1_000_000)
    expect(reloadForNewBuild(1_000_000 + 61_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })
})

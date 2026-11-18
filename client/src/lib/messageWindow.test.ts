import { describe, expect, it } from 'vitest'
import { HISTORY_WINDOW, maxWindowStart, normalizeWindowStart, windowBounds, windowStartForIndex } from './messageWindow'

describe('окно истории сообщений', () => {
  it('не уходит за границы списка', () => {
    expect(normalizeWindowStart(-50, 500)).toBe(0)
    expect(normalizeWindowStart(9999, 500)).toBe(300)
    expect(normalizeWindowStart(Number.NaN, 500)).toBe(0)
    expect(normalizeWindowStart(120.9, 500)).toBe(120)
  })

  it('для короткой истории начинается с нуля и покрывает всё', () => {
    expect(maxWindowStart(50)).toBe(0)
    expect(windowBounds(0, 50)).toEqual({ start: 0, end: 50 })
  })

  it('ставит найденное сообщение в середину окна', () => {
    expect(windowStartForIndex(0, 1000)).toBe(0)
    expect(windowStartForIndex(500, 1000)).toBe(400)
    // у самого конца окно прижимается к хвосту, но не выходит за него
    expect(windowStartForIndex(999, 1000)).toBe(800)
  })

  it('обрезает окно по концу списка', () => {
    expect(windowBounds(300, 500)).toEqual({ start: 300, end: 500 })
    expect(windowBounds(450, 500)).toEqual({ start: 300, end: 500 })
    expect(HISTORY_WINDOW).toBe(200)
  })
})

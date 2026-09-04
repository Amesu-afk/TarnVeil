/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureHistoryScroll, restoreHistoryScroll } from './historyScroll'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function historyFixture(attribute = 'data-mid') {
  const container = document.createElement('div')
  const message = document.createElement('div')
  message.setAttribute(attribute, 'reading')
  container.append(message)
  document.body.append(container)
  container.scrollTop = 80
  let contentTop = 70
  let height = 1000
  Object.defineProperty(container, 'scrollHeight', { get: () => height })
  vi.spyOn(container, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 100, 400, 300))
  vi.spyOn(message, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 100 + contentTop - container.scrollTop, 400, 60),
  )
  return {
    container,
    message,
    prepend(pixels: number) { contentTop += pixels; height += pixels },
    append(pixels: number) { height += pixels },
    offset: () => message.getBoundingClientRect().top - container.getBoundingClientRect().top,
  }
}

describe('history pagination scroll position', () => {
  it.each(['data-mid', 'data-group-mid'])('keeps the partially visible %s message in place', (attribute) => {
    const fixture = historyFixture(attribute)
    const anchor = captureHistoryScroll(fixture.container)
    fixture.prepend(400)
    restoreHistoryScroll(fixture.container, anchor)
    expect(fixture.container.scrollTop).toBe(480)
    expect(fixture.offset()).toBe(-10)
  })

  it('does not add the page height twice when the browser already anchored the scroll', () => {
    const fixture = historyFixture()
    const anchor = captureHistoryScroll(fixture.container)
    fixture.prepend(400)
    fixture.container.scrollTop += 400 // Native browser scroll anchoring.
    restoreHistoryScroll(fixture.container, anchor)
    expect(fixture.container.scrollTop).toBe(480)
    expect(fixture.offset()).toBe(-10)
  })

  it('ignores new messages below the anchor and accounts for a removed loading indicator', () => {
    const fixture = historyFixture()
    const anchor = captureHistoryScroll(fixture.container)
    fixture.prepend(400 - 32)
    fixture.append(200)
    restoreHistoryScroll(fixture.container, anchor)
    expect(fixture.container.scrollTop).toBe(448)
    expect(fixture.offset()).toBe(-10)
  })

  it('uses the original scrollTop if the anchored message was removed', () => {
    const fixture = historyFixture()
    const anchor = captureHistoryScroll(fixture.container)
    fixture.message.remove()
    fixture.prepend(400)
    fixture.container.scrollTop += 400
    restoreHistoryScroll(fixture.container, anchor)
    expect(fixture.container.scrollTop).toBe(480)
  })

  it('does not apply an old chat snapshot to a different list', () => {
    const old = historyFixture()
    const next = historyFixture()
    const anchor = captureHistoryScroll(old.container)
    next.prepend(400)
    restoreHistoryScroll(next.container, anchor)
    expect(next.container.scrollTop).toBe(80)
  })
})

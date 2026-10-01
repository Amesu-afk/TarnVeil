// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { animateCircleDeletion } from './circleDeletion'

const callbacks = new Map<number, FrameRequestCallback>()
let nextId = 0
let drawImage: ReturnType<typeof vi.fn>
let cancel: ReturnType<typeof vi.fn>

function nextFrame(time: number) {
  const current = [...callbacks.values()]
  callbacks.clear()
  current.forEach((callback) => callback(time))
}
function message(ready = 2) {
  const stage = document.createElement('div')
  stage.innerHTML = '<div class="ms-bubble circle"><div class="ms-video-circle expanded"><video></video></div></div>'
  document.body.appendChild(stage)
  const bubble = stage.firstElementChild as HTMLElement
  const circle = bubble.firstElementChild as HTMLElement
  const video = circle.querySelector('video')!
  vi.spyOn(circle, 'getBoundingClientRect').mockReturnValue({ width: 320, height: 320, left: 16, top: 40 } as DOMRect)
  Object.defineProperties(video, { videoWidth: { value: 480 }, videoHeight: { value: 640 }, readyState: { value: ready } })
  return { stage, bubble, circle, video }
}

beforeEach(() => {
  callbacks.clear()
  drawImage = vi.fn()
  cancel = vi.fn()
  vi.spyOn(performance, 'now').mockReturnValue(0)
  vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { callbacks.set(++nextId, callback); return nextId }))
  vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => callbacks.delete(id)))
  vi.stubGlobal('devicePixelRatio', 3)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, scale: vi.fn(), clearRect: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), translate: vi.fn(), rotate: vi.fn() } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('Animation', class {})
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: vi.fn(() => ({ cancel })) })
})
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); delete (HTMLElement.prototype as Partial<HTMLElement>).animate })

describe('sent circle deletion', () => {
  it('freezes the video and uses one bounded canvas for particles', () => {
    const { bubble, circle, video } = message()
    const effect = animateCircleDeletion(bubble, 1200)!
    expect(video.pause).toHaveBeenCalledOnce()
    expect(circle.style.width).toBe('320px')
    expect(circle.style.height).toBe('320px')
    expect(circle.style.maxWidth).toBe('none')
    expect(video.style.visibility).toBe('hidden')
    const frozen = circle.querySelector<HTMLCanvasElement>('.ms-video-circle-frozen')!
    expect(frozen.width).toBe(480) // DPR capped at 1.5 on dense Android screens
    expect(document.querySelectorAll('.ms-shatter-overlay').length).toBe(1)
    expect(document.querySelector('.ms-shatter-overlay')?.tagName).toBe('CANVAS')
    const overlay = document.querySelector<HTMLCanvasElement>('.ms-shatter-overlay')!
    expect(overlay.width).toBe(frozen.width)
    expect(overlay.height).toBe(frozen.height)
    drawImage.mockClear()
    nextFrame(350)
    expect(drawImage.mock.calls.length).toBeGreaterThan(0)
    expect(drawImage.mock.calls.length).toBeLessThanOrEqual(144)
    effect.cancel()
    expect(document.querySelector('canvas')).toBeNull()
    expect(circle.style.width).toBe('')
    expect(circle.style.height).toBe('')
    expect(circle.style.maxWidth).toBe('')
    expect(video.style.visibility).toBe('')
    expect(cancel).toHaveBeenCalledOnce()
    expect(callbacks.size).toBe(0)
  })

  it('finishes all particles before the row starts to collapse', () => {
    const { bubble } = message()
    animateCircleDeletion(bubble, 1200)
    nextFrame(940) // row collapses at 960ms
    expect(document.querySelector('.ms-shatter-overlay')).toBeNull()
    expect(callbacks.size).toBe(0)
  })

  it('stops drawing when navigating away removes the message', () => {
    const { stage, bubble } = message()
    animateCircleDeletion(bubble, 1200)
    stage.remove()
    nextFrame(100)
    expect(callbacks.size).toBe(0)
  })

  it('falls back to a fade when neither a decoded frame nor a poster is available', () => {
    const { bubble, circle } = message(0)
    circle.style.width = '250px'
    const effect = animateCircleDeletion(bubble, 1200)!
    expect(document.querySelector('canvas')).toBeNull()
    expect(callbacks.size).toBe(0)
    effect.cancel()
    expect(circle.style.width).toBe('250px')
  })

  it('leaves ordinary messages to their existing deletion effect', () => {
    const bubble = document.createElement('div')
    document.body.appendChild(bubble)
    expect(animateCircleDeletion(bubble, 1200)).toBeNull()
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled()
  })
})

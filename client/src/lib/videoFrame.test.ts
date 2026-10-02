// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { videoFrame, videoPoster } from './videoFrame'

afterEach(() => vi.restoreAllMocks())

function video(width: number, height: number, ready = 2) {
  const source = document.createElement('video')
  Object.defineProperties(source, { videoWidth: { value: width }, videoHeight: { value: height }, readyState: { value: ready } })
  return source
}

describe('video frame snapshots', () => {
  it('center crops a portrait video to match the circular player', () => {
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
    const source = video(480, 640)
    const frame = videoFrame(source)
    expect(frame?.width).toBe(320)
    expect(frame?.height).toBe(320)
    expect(drawImage).toHaveBeenCalledWith(source, 0, 80, 480, 480, 0, 0, 320, 320)
  })

  it('does not snapshot metadata-only video', () => {
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    expect(videoFrame(video(480, 640, 1))).toBeNull()
    expect(context).not.toHaveBeenCalled()
  })

  it('can freeze a decoded poster if the native video has no frame', () => {
    const drawImage = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
    const source = document.createElement('img')
    Object.defineProperties(source, { naturalWidth: { value: 640 }, naturalHeight: { value: 480 } })
    expect(videoFrame(source, 200)?.width).toBe(200)
    expect(drawImage).toHaveBeenCalledWith(source, 80, 0, 480, 480, 0, 0, 200, 200)
  })

  it('leaves playback usable when a frame cannot be exported', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => { throw new DOMException('tainted', 'SecurityError') })
    expect(videoPoster(video(200, 200))).toBeNull()
  })

  it('can reject an empty black startup frame but retain a genuinely dark clip on the bounded retry', () => {
    const pixels = new Uint8ClampedArray(320 * 320 * 4)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), getImageData: () => ({ data: pixels }) } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,frame')
    const source = video(480, 480)
    expect(videoPoster(source, true)).toBeNull()
    expect(videoPoster(source, false)).toContain('frame')
    pixels[0] = 40
    expect(videoPoster(source, true)).toContain('frame')
  })
})

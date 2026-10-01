// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import VideoCircle from './VideoCircle'
import { videoPoster } from '../lib/videoFrame'

vi.mock('../lib/videoFrame', () => ({ videoPoster: vi.fn() }))

function media(container: HTMLElement) {
  const video = container.querySelector('video')!
  Object.defineProperty(video, 'duration', { configurable: true, value: 10 })
  Object.defineProperty(video, 'paused', { configurable: true, writable: true, value: true })
  return video
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.mocked(videoPoster).mockReturnValue('data:image/jpeg;base64,first-frame')
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, writable: true, value: false })
    fireEvent.play(this)
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, writable: true, value: true })
    fireEvent.pause(this)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals() })

describe('circular video playback', () => {
  it('keeps the poster and duration when cached media loads before passive effects', () => {
    function CachedMedia() {
      const ref = useRef<HTMLDivElement>(null)
      useLayoutEffect(() => {
        const video = media(ref.current!)
        fireEvent.loadedMetadata(video)
        fireEvent.loadedData(video)
      }, [])
      return <div ref={ref}><VideoCircle src="blob:cached" /></div>
    }
    const { container } = render(<CachedMedia />)
    expect(container.querySelector('.ms-video-circle-poster')).toBeTruthy()
    expect(container.querySelector('.ms-video-circle-time')?.textContent).toBe('0:10')
  })

  it('shows the decoded first frame without autoplay or a progress ring', () => {
    const { container } = render(<VideoCircle src="blob:first" />)
    const video = media(container)
    fireEvent.loadedData(video)
    expect(videoPoster).toHaveBeenCalledWith(video)
    expect(video.poster).toBe('data:image/jpeg;base64,first-frame')
    expect(container.querySelector('.ms-video-circle-poster')).toBeTruthy()
    expect(container.querySelector('.ms-video-circle')?.classList.contains('idle')).toBe(true)
    expect(video.play).not.toHaveBeenCalled()
  })

  it('requests the first frame after metadata but ignores the tiny seek as playback', () => {
    vi.mocked(videoPoster).mockReturnValueOnce(null)
    const { container } = render(<VideoCircle src="blob:first" />)
    const video = media(container)
    fireEvent.loadedMetadata(video)
    expect(video.currentTime).toBe(0.001)
    fireEvent.timeUpdate(video)
    fireEvent.seeked(video)
    expect(container.querySelector('.ms-video-circle')?.classList.contains('idle')).toBe(true)
    expect(video.play).not.toHaveBeenCalled()
    expect(videoPoster).toHaveBeenCalledTimes(2)
  })

  it('enlarges on play, stays large on pause and restores the first frame at the end', () => {
    const { container } = render(<VideoCircle src="blob:first" />)
    const video = media(container)
    fireEvent.loadedMetadata(video)
    fireEvent.loadedData(video)
    fireEvent.click(screen.getByRole('button', { name: 'Воспроизвести' }))
    const circle = container.querySelector('.ms-video-circle')!
    expect(circle.classList.contains('expanded')).toBe(true)
    expect(container.querySelector('.ms-video-circle-poster')).toBeNull()
    video.currentTime = 3
    fireEvent.click(video)
    expect(circle.classList.contains('expanded')).toBe(true)
    expect(circle.classList.contains('playing')).toBe(false)
    expect(container.querySelector('.ms-video-circle-time')?.textContent).toBe('0:07')
    fireEvent.ended(video)
    expect(video.currentTime).toBe(0)
    expect(circle.classList.contains('expanded')).toBe(false)
    expect(container.querySelector('.ms-video-circle-poster')).toBeTruthy()
  })

  it('pauses and shrinks the previous circle when another starts', () => {
    const { container } = render(<><VideoCircle src="blob:first" /><VideoCircle src="blob:second" /></>)
    const [first, second] = Array.from(container.querySelectorAll('video'))
    Object.defineProperty(first, 'paused', { configurable: true, writable: true, value: true })
    Object.defineProperty(second, 'paused', { configurable: true, writable: true, value: true })
    fireEvent.click(first)
    first.currentTime = 2
    fireEvent.click(second)
    expect(first.paused).toBe(true)
    expect(first.parentElement?.classList.contains('expanded')).toBe(false)
    expect(second.parentElement?.classList.contains('playing')).toBe(true)
    expect(second.parentElement?.classList.contains('expanded')).toBe(true)
  })

  it('discards the previous poster and playback state when the attachment changes', () => {
    const { container, rerender } = render(<VideoCircle src="blob:first" />)
    const first = media(container)
    fireEvent.loadedData(first)
    fireEvent.click(first)
    rerender(<VideoCircle src="blob:second" />)
    const second = media(container)
    expect(second).not.toBe(first)
    expect(second.poster).toBe('')
    expect(container.querySelector('.expanded')).toBeNull()
    expect(container.querySelector('.ms-video-circle-poster')).toBeNull()
    vi.mocked(videoPoster).mockReturnValue('data:image/jpeg;base64,second-frame')
    fireEvent.loadedData(second)
    expect(second.poster).toContain('second-frame')
  })

  it('handles a rejected playback request without enlarging the circle', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValue(new Error('playback denied'))
    const { container } = render(<VideoCircle src="blob:first" />)
    fireEvent.click(screen.getByRole('button', { name: 'Воспроизвести' }))
    await Promise.resolve()
    expect(container.querySelector('.expanded')).toBeNull()
    expect(container.querySelector('.playing')).toBeNull()
  })

  it('stops playback when leaving the chat unmounts the player', () => {
    const { container, unmount } = render(<VideoCircle src="blob:first" />)
    const video = media(container)
    fireEvent.click(video)
    expect(video.paused).toBe(false)
    unmount()
    expect(video.paused).toBe(true)
  })

  it.each([100, 400])('keeps the expanding circle above the composer at vertical position %s', (top) => {
    const disconnect = vi.fn()
    let resized = () => {}
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback }
      observe() {}
      disconnect = disconnect
    })
    const { container, unmount } = render(<div className="ms-msgs"><VideoCircle src="blob:first" /></div>)
    const list = container.querySelector<HTMLElement>('.ms-msgs')!
    let size = 356
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this === list ? new DOMRect(0, 0, 390, 600) : new DOMRect(12, top - list.scrollTop, size, size)
    })
    fireEvent.click(media(container))
    expect(list.scrollTop).toBe(Math.max(0, top + size - 600))
    size = 380
    resized()
    expect(list.scrollTop).toBe(Math.max(0, top + size - 600))
    fireEvent.wheel(list)
    expect(disconnect).toHaveBeenCalled()
    unmount()
  })
})

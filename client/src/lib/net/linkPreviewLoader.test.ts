import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { loadLinkPreview, resetLinkPreviewCacheForTests } from './linkPreviewLoader'

vi.mock('./api', () => ({ api: { getLinkPreview: vi.fn() } }))
const getPreview = vi.mocked(api.getLinkPreview)

beforeEach(() => { resetLinkPreviewCacheForTests(); getPreview.mockReset() })
afterEach(() => { resetLinkPreviewCacheForTests(); vi.useRealTimers() })

describe('shared link preview loading', () => {
  it.each([
    { title: 'Dune', image: 'https://cdn.example.com/dune.jpg' },
    { title: 'Reddit video', embed: 'https://www.redditmedia.com/mediaembed/abc' }
  ])('retains previous media when refresh returns a partial card, without extending its one-day lifetime: $title', async rich => {
    vi.useFakeTimers()
    getPreview.mockResolvedValueOnce(rich).mockResolvedValue({ title: 'Dune — Google Images', unavailable: 'no_image' })
    expect(await loadLinkPreview('https://example.com/dune', 'session-a')).toEqual(rich)
    await vi.advanceTimersByTimeAsync(300_001)
    expect(await loadLinkPreview('https://example.com/dune', 'session-a')).toEqual(rich)
    expect(await loadLinkPreview('https://example.com/dune', 'session-a')).toEqual(rich)
    expect(getPreview).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    const expired = await loadLinkPreview('https://example.com/dune', 'session-a')
    expect(expired.image || expired.embed).toBeUndefined()
  })
  it('shares one request across repeated messages and retains it when the chat is reopened', async () => {
    getPreview.mockResolvedValue({ title: 'Article', image: 'https://cdn.example.com/cover.jpg' })
    const previews = await Promise.all(Array.from({ length: 35 }, () => loadLinkPreview('https://example.com/article', 'session-a')))
    expect(previews.every(preview => preview.title === 'Article')).toBe(true)
    expect((await loadLinkPreview('https://example.com/article', 'session-a')).title).toBe('Article')
    expect(getPreview).toHaveBeenCalledOnce()
  })

  it('does not share cached metadata across authentication sessions', async () => {
    getPreview.mockResolvedValueOnce({ title: 'First session' }).mockResolvedValueOnce({ title: 'Second session' })
    expect((await loadLinkPreview('https://example.com/article', 'session-a')).title).toBe('First session')
    expect((await loadLinkPreview('https://example.com/article', 'session-b')).title).toBe('Second session')
    expect(getPreview).toHaveBeenCalledTimes(2)
  })

  it('recovers a rate-limited preview automatically after the server retry interval', async () => {
    vi.useFakeTimers()
    getPreview.mockRejectedValueOnce({ status: 429, data: { retryAfterSec: 3 } }).mockResolvedValueOnce({ title: 'Recovered' })
    const pending = loadLinkPreview('https://example.com/article', 'session-a')
    await vi.advanceTimersByTimeAsync(2999)
    expect(getPreview).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect((await pending).title).toBe('Recovered')
    expect(getPreview).toHaveBeenCalledTimes(2)
  })

  it('cancels a scheduled retry after the last card is removed', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    getPreview.mockRejectedValue({ status: 429, data: { retryAfterSec: 20 } })
    const pending = loadLinkPreview('https://example.com/article', 'session-a', controller.signal)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    await rejected
    await vi.advanceTimersByTimeAsync(60_000)
    expect(getPreview).toHaveBeenCalledOnce()
  })

  it('keeps the shared request alive while another card still needs it', async () => {
    let finish!: (value: { title: string }) => void
    getPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const first = new AbortController(), second = new AbortController()
    const removed = loadLinkPreview('https://example.com/article', 'session-a', first.signal)
    const rejected = expect(removed).rejects.toMatchObject({ name: 'AbortError' })
    const remaining = loadLinkPreview('https://example.com/article', 'session-a', second.signal)
    await Promise.resolve()
    first.abort()
    await rejected
    expect(getPreview.mock.calls[0][2]?.aborted).toBe(false)
    finish({ title: 'Still needed' })
    expect((await remaining).title).toBe('Still needed')
    expect(getPreview).toHaveBeenCalledOnce()
  })

  it('expires empty results so temporary unavailable metadata is not retained forever', async () => {
    vi.useFakeTimers()
    getPreview.mockResolvedValueOnce({}).mockResolvedValueOnce({ title: 'Now available' })
    expect(await loadLinkPreview('https://example.com/article', 'session-a')).toEqual({})
    // Пустой ответ кэшируется на минуту: сервер уже держит негативный кэш дольше,
    // а клиент не должен дёргать его на каждый ре-рендер.
    await vi.advanceTimersByTimeAsync(60_001)
    expect((await loadLinkPreview('https://example.com/article', 'session-a')).title).toBe('Now available')
    expect(getPreview).toHaveBeenCalledTimes(2)
  })
})

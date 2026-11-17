// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from '../../lib/net/api'
import { renderContent } from '../../lib/format'
import LinkPreview from './LinkPreview'
import { resetLinkPreviewCacheForTests } from '../../lib/net/linkPreviewLoader'

vi.mock('../../lib/net/api', () => ({ api: { getLinkPreview: vi.fn() } }))
const getPreview = vi.mocked(api.getLinkPreview)

beforeEach(() => { resetLinkPreviewCacheForTests(); getPreview.mockReset() })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('link previews in messages', () => {
  it('adapts the Reddit media box to the loaded poster and keeps that ratio when playing', async () => {
    getPreview.mockResolvedValue({ title: 'Video', image: 'https://preview.redd.it/post.png', embed: 'https://www.redditmedia.com/mediaembed/abc' })
    const { container } = render(<LinkPreview url="https://www.reddit.com/r/test/comments/abc/post/" token="token" />)
    const play = await screen.findByRole('button', { name: 'Воспроизвести видео' })
    const poster = container.querySelector('.lp-embed-poster')!
    Object.defineProperties(poster, { naturalWidth: { value: 1920 }, naturalHeight: { value: 1080 } })
    fireEvent.load(poster)
    const media = container.querySelector<HTMLElement>('.lp-embed-media')!
    expect(Number.parseFloat(media.style.aspectRatio)).toBeCloseTo(16 / 9)
    fireEvent.click(play)
    expect(media.querySelector('iframe')).toBeTruthy()
    expect(Number.parseFloat(media.style.aspectRatio)).toBeCloseTo(16 / 9)
  })

  it('paints the short Reddit clip before the official player starts and falls back to the poster', async () => {
    getPreview.mockResolvedValue({
      title: 'Reddit video',
      image: 'https://preview.redd.it/post.png',
      video: 'https://v.redd.it/abc/CMAF_96.mp4',
      videoType: 'video/mp4',
      embed: 'https://www.redditmedia.com/mediaembed/abc'
    })
    const { container } = render(<LinkPreview url="https://www.reddit.com/r/test/comments/abc/post/" token="token" />)
    await screen.findByRole('button', { name: 'Воспроизвести видео' })
    const clip = container.querySelector<HTMLVideoElement>('.lp-embed-poster')!
    expect(clip.tagName).toBe('VIDEO')
    expect(clip.getAttribute('src')).toBe('https://v.redd.it/abc/CMAF_96.mp4')
    expect(clip.muted).toBe(true)
    fireEvent.error(clip)
    const poster = container.querySelector<HTMLImageElement>('.lp-embed-poster')!
    expect(poster.tagName).toBe('IMG')
    expect(poster.getAttribute('src')).toBe('https://preview.redd.it/post.png')
  })

  it('uses a side thumbnail for summary cards and releases its space when the image fails', async () => {
    getPreview.mockResolvedValue({ title: 'Pat & Mat', description: 'Two neighbours', image: 'https://cdn.example.com/collage.png', imageLayout: 'thumbnail' })
    const { container } = render(<LinkPreview url="https://example.com/topic" token="token" />)
    const image = await screen.findByRole('img', { name: 'Pat & Mat' })
    expect(container.querySelector('.lp-thumbnail')).toBeTruthy()
    fireEvent.error(image)
    expect(container.querySelector('.lp-thumbnail')).toBeNull()
    expect(screen.getByRole('link', { name: 'Pat & Mat' })).toBeTruthy()
  })

  it('loads only the official Reddit player on demand, keeping its poster until the click', async () => {
    getPreview.mockResolvedValue({ title: 'Reddit video', image: 'https://preview.redd.it/post.png', embed: 'https://www.redditmedia.com/mediaembed/1wwpfd9' })
    const bubbleClick = vi.fn()
    const { container } = render(<div onClick={bubbleClick}><LinkPreview url="https://www.reddit.com/r/test/comments/1wwpfd9/post/" token="token" /></div>)
    const button = await screen.findByRole('button', { name: 'Воспроизвести видео' })
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('.lp-embed-poster')?.getAttribute('src')).toBe('https://preview.redd.it/post.png')
    fireEvent.click(button)
    const player = screen.getByTitle('Reddit video')
    expect(player.getAttribute('src')).toBe('https://www.redditmedia.com/mediaembed/1wwpfd9')
    expect(player.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups')
    expect(bubbleClick).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: 'Reddit video' }).getAttribute('href')).toBe('https://www.reddit.com/r/test/comments/1wwpfd9/post/')
  })

  it.each(['https://evil.example/player', 'https://www.redditmedia.com.evil.example/mediaembed/abc', 'https://www.redditmedia.com/mediaembed/abc?url=https://evil.example'])('rejects an untrusted embed URL: %s', async embed => {
    getPreview.mockResolvedValue({ title: 'Article', embed })
    const { container } = render(<LinkPreview url="https://example.com/" token="token" />)
    await screen.findByRole('link', { name: 'Article' })
    expect(container.querySelector('iframe')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Воспроизвести видео' })).toBeNull()
  })

  it('explains a confirmed provider restriction and keeps its original link available', async () => {
    const url = 'https://www.dns-shop.ru/product/id/name/'
    getPreview.mockResolvedValue({ title: 'DNS', unavailable: 'restricted' })
    render(<LinkPreview url={url} token="token" />)
    expect((await screen.findByRole('link', { name: 'DNS' })).getAttribute('href')).toBe(url)
    expect(screen.getByText('Сайт ограничил предпросмотр. Откройте ссылку, чтобы посмотреть страницу.')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })
  it('shows an extensionless image below its original link without requiring a title', async () => {
    const url = 'https://encrypted-tbn0.gstatic.com/images?q=tbn:example&s=10'
    getPreview.mockResolvedValue({ image: url })
    const onBubbleClick = vi.fn()
    const { container } = render(<div onClick={onBubbleClick}>{renderContent(url, undefined, undefined, undefined, undefined, 'token')}</div>)
    const image = await screen.findByRole('img', { name: 'Изображение по ссылке' })
    expect(screen.getByRole('link').getAttribute('href')).toBe(url)
    expect(image.getAttribute('src')).toBe(url)
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(container.querySelector('.lp-content')).toBeNull()
    fireEvent.click(image)
    expect(screen.getByRole('dialog', { name: 'Просмотр изображения' })).toBeTruthy()
    expect(onBubbleClick).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('puts the site, title and description above the article image', async () => {
    getPreview.mockResolvedValue({ site: 'Хабр', title: 'Домашний сервер', description: 'Как опубликовать сервис', image: 'https://cdn.example.com/article.jpg' })
    const { container } = render(<LinkPreview url="https://habr.com/ru/articles/1038422/" token="token" />)
    await screen.findByRole('link', { name: 'Домашний сервер' })
    const card = container.querySelector('.lp-card')!
    expect(card.firstElementChild?.className).toBe('lp-content')
    expect(card.lastElementChild?.className).toBe('lp-media')
    expect(screen.getByText('Хабр')).toBeTruthy()
    expect(screen.getByText('Как опубликовать сервис')).toBeTruthy()
  })

  it('plays a Tenor video on demand and falls back to its image if playback fails', async () => {
    getPreview.mockResolvedValue({ site: 'Tenor', title: 'Кот', image: 'https://media.tenor.com/cat.gif', video: 'https://media.tenor.com/cat.mp4', videoType: 'video/mp4' })
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    const bubbleDoubleClick = vi.fn()
    const { container } = render(<div onDoubleClick={bubbleDoubleClick}><LinkPreview url="https://tenor.com/view/cat" token="token" /></div>)
    const button = await screen.findByRole('button', { name: 'Воспроизвести видео' })
    const video = container.querySelector('video')!
    expect(video.getAttribute('preload')).toBe('none')
    expect(video.hasAttribute('autoplay')).toBe(false)
    expect(video.hasAttribute('controls')).toBe(false)
    expect(video.getAttribute('poster')).toBe('https://media.tenor.com/cat.gif')
    fireEvent.click(button)
    expect(play).toHaveBeenCalledOnce()
    fireEvent.play(video)
    expect(video.hasAttribute('controls')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Воспроизвести видео' })).toBeNull()
    fireEvent.error(video)
    const image = screen.getByRole('img', { name: 'Кот' })
    expect(image.getAttribute('src')).toBe('https://media.tenor.com/cat.gif')
    fireEvent.doubleClick(image)
    expect(bubbleDoubleClick).not.toHaveBeenCalled()
    fireEvent.error(image)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('link', { name: 'Кот' })).toBeTruthy()
  })

  it('removes a broken image-only preview while leaving the source link available', async () => {
    const url = 'https://example.com/image'
    getPreview.mockResolvedValue({ image: url })
    const { container } = render(<>{renderContent(url, undefined, undefined, undefined, undefined, 'token')}</>)
    fireEvent.error(await screen.findByRole('img', { name: 'Изображение по ссылке' }))
    expect(container.querySelector('.lp-card')).toBeNull()
    expect(screen.getByRole('link').getAttribute('href')).toBe(url)
  })

  it('ignores an outdated response after the message URL changes', async () => {
    let finishOld!: (value: { title: string }) => void
    getPreview.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve }))
    getPreview.mockResolvedValueOnce({ title: 'Новая ссылка' })
    const { rerender } = render(<LinkPreview url="https://example.com/old" token="token" />)
    await waitFor(() => { expect(getPreview).toHaveBeenCalledOnce() })
    rerender(<LinkPreview url="https://example.com/new" token="token" />)
    await screen.findByRole('link', { name: 'Новая ссылка' })
    finishOld({ title: 'Старая ссылка' })
    await waitFor(() => { expect(screen.queryByText('Старая ссылка')).toBeNull() })
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://example.com/new')
  })

  it('leaves a plain link when metadata is unavailable and does not request it without a token', async () => {
    getPreview.mockRejectedValue(new Error('Network unavailable'))
    const { container, rerender } = render(<LinkPreview url="https://example.com/" token="token" />)
    await waitFor(() => { expect(getPreview).toHaveBeenCalledOnce() })
    expect(container.querySelector('.lp-card')).toBeNull()
    getPreview.mockClear()
    rerender(<LinkPreview url="https://example.com/another" />)
    expect(getPreview).not.toHaveBeenCalled()
  })
})

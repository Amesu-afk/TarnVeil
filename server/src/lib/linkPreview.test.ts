import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchLinkPreview, isPrivateAddress } from './linkPreview'

const { lookupMock, requestMock } = vi.hoisted(() => ({ lookupMock: vi.fn(), requestMock: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: lookupMock }))
vi.mock('node:http', () => ({ request: requestMock }))
vi.mock('node:https', () => ({ request: requestMock }))

type StubResponse = { status?: number; contentType?: string; body?: string; location?: string; size?: number }
let responses: StubResponse[]
let streams: PassThrough[]

beforeEach(() => {
  responses = []
  streams = []
  lookupMock.mockReset().mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
  requestMock.mockReset().mockImplementation((_options, onResponse) => {
    const request = Object.assign(new EventEmitter(), {
      end: () => {
        queueMicrotask(() => {
          const stub = responses.shift()
          if (!stub) { request.emit('error', new Error('Missing response fixture')); return }
          const response = Object.assign(new PassThrough(), {
            statusCode: stub.status ?? 200,
            headers: { 'content-type': stub.contentType ?? 'text/html', location: stub.location, 'content-length': stub.size }
          })
          streams.push(response)
          onResponse(response)
          if (!response.destroyed) response.end(stub.body ?? '')
        })
      },
      destroy: (error: Error) => { request.emit('error', error) }
    })
    return request
  })
})
afterEach(() => { vi.restoreAllMocks() })

describe('link-preview SSRF address filter', () => {
  it.each([
    '::127.0.0.1',
    '::7f00:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::127.0.0.1'
  ])('blocks an IPv6 form that resolves to loopback: %s', (address) => {
    expect(isPrivateAddress(address)).toBe(true)
  })

  it('does not treat an IPv4-compatible public address as private', () => {
    expect(isPrivateAddress('::8.8.8.8')).toBe(false)
  })
})

describe('fetchLinkPreview', () => {
  it('recognizes the Google image URL by MIME type without reading its body', async () => {
    const url = 'https://encrypted-tbn0.gstatic.com/images?q=tbn:example&s=10'
    responses.push({ contentType: 'image/jpeg; charset=binary', size: 10_000_000 })
    expect(await fetchLinkPreview(url)).toEqual({ image: url })
    expect(streams[0].destroyed).toBe(true)
    expect(streams[0].listenerCount('data')).toBe(0)
    expect(requestMock.mock.calls[0][0]).toMatchObject({ hostname: '8.8.8.8', servername: 'encrypted-tbn0.gstatic.com' })
  })

  it('recognizes a direct video without downloading it', async () => {
    responses.push({ contentType: 'video/mp4', size: 100_000_000 })
    expect(await fetchLinkPreview('https://cdn.example.com/watch?id=1')).toEqual({ video: 'https://cdn.example.com/watch?id=1', videoType: 'video/mp4' })
    expect(streams[0].destroyed).toBe(true)
  })

  it('follows public redirects and uses the final image URL', async () => {
    responses.push({ status: 302, location: 'https://cdn.example.com/image' }, { contentType: 'image/webp' })
    expect(await fetchLinkPreview('https://example.com/photo')).toEqual({ image: 'https://cdn.example.com/image' })
    expect(lookupMock).toHaveBeenCalledWith('cdn.example.com', { all: true, verbatim: true })
  })

  it('extracts Tenor Twitter image and stream metadata, including apostrophes', async () => {
    responses.push({ body: `<meta property="og:site_name" content="Tenor">
      <meta property="og:title" content="Cat's GIF">
      <meta content="Watch &amp; share" name="twitter:description">
      <meta name="twitter:image" content="https://media1.tenor.com/cat.gif">
      <meta name="twitter:player:stream" content="https://media.tenor.com/cat.mp4">
      <meta name="twitter:player:stream:content_type" content="video/mp4">` })
    expect(await fetchLinkPreview('https://tenor.com/view/cat')).toMatchObject({ site: 'Tenor', title: "Cat's GIF", description: 'Watch & share', image: 'https://media1.tenor.com/cat.gif', video: 'https://media.tenor.com/cat.mp4', videoType: 'video/mp4' })
  })

  it('preserves article previews and resolves relative OpenGraph images', async () => {
    responses.push({ body: '<meta property="og:title" content="Article"><meta property="og:image" content="/cover.jpg"><meta name="description" content="About this article">' })
    expect(await fetchLinkPreview('https://example.com/articles/1')).toMatchObject({ title: 'Article', description: 'About this article', image: 'https://example.com/cover.jpg' })
  })

  it('does not embed an HTML player as a video file', async () => {
    responses.push({ body: '<meta property="og:title" content="Video"><meta property="og:video" content="https://example.com/embed/123"><meta property="og:video:type" content="text/html">' })
    const preview = await fetchLinkPreview('https://example.com/watch')
    expect(preview.title).toBe('Video')
    expect(preview.video).toBeUndefined()
  })

  it('rejects redirects to private addresses before requesting them', async () => {
    responses.push({ status: 302, location: 'https://private.example.com/image' })
    lookupMock.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }]).mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
    await expect(fetchLinkPreview('https://example.com/redirect')).rejects.toThrow('Private or unresolved address')
    expect(requestMock).toHaveBeenCalledOnce()
  })

  it('omits private image and video metadata while keeping the title', async () => {
    responses.push({ body: '<meta property="og:title" content="Article"><meta property="og:image" content="https://private.example.com/image"><meta property="og:video" content="https://private.example.com/movie.mp4">' })
    lookupMock.mockImplementation(async (hostname) => [{ address: hostname === 'private.example.com' ? '10.0.0.1' : '8.8.8.8', family: 4 }])
    const preview = await fetchLinkPreview('https://example.com/article')
    expect(preview.title).toBe('Article')
    expect(preview.image).toBeUndefined()
    expect(preview.video).toBeUndefined()
    expect(requestMock).toHaveBeenCalledOnce()
  })

  it('retains the HTML body limit and rejects unsupported downloads', async () => {
    responses.push({ size: 600_000 }, { contentType: 'application/pdf' })
    await expect(fetchLinkPreview('https://example.com/large')).rejects.toThrow('too large')
    await expect(fetchLinkPreview('https://example.com/file')).rejects.toThrow('Unsupported preview content type')
  })
})

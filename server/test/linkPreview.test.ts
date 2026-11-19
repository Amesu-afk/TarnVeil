import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Route = {
  body: string
  chunks?: string[]
  contentType?: string
  status?: number
  headers?: Record<string, string>
}

const state = vi.hoisted(() => ({
  respond: (_host: string, _path: string, _method: string): Route => { throw new Error('Unexpected preview request') }
}))

function responseFor(route: Route) {
  const response = Readable.from((route.chunks ?? [route.body]).map(Buffer.from)) as Readable & {
    statusCode: number
    headers: Record<string, string>
  }
  response.statusCode = route.status ?? 200
  response.headers = {
    'content-type': route.contentType ?? 'text/html; charset=utf-8',
    ...route.headers
  }
  return response
}

function requestMock(options: { servername?: string; path?: string; method?: string }, callback: (response: unknown) => void) {
  const response = responseFor(state.respond(options.servername ?? '', options.path ?? '', options.method ?? 'GET'))
  process.nextTick(() => callback(response))
  const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: (error?: Error) => void }
  request.end = () => {}
  request.destroy = (error?: Error) => { if (error) request.emit('error', error) }
  return request
}

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }])
}))
vi.mock('node:http', () => ({ request: requestMock }))
vi.mock('node:https', () => ({ request: requestMock }))

import { fetchLinkPreview, resetLinkPreviewCaches } from '../src/lib/linkPreview'

const redditUrl = 'https://www.reddit.com/r/DeepRockGalactic/comments/1xyio5d/season_07_keyart_and_date_reveal/'
const redditVideoUrl = 'https://www.reddit.com/r/DeepRockGalactic/comments/1xykni2/another_teaser_not_an_overclock_this_time/'

const escapeAttribute = (value: unknown) => JSON.stringify(value).replace(/"/g, '&quot;')

function redditEmbed(body: { post: Record<string, unknown>; media?: string }) {
  return `<!doctype html><html><head></head><body>
    <shreddit-screenview-data data="${escapeAttribute({ post: body.post })}"></shreddit-screenview-data>
    <h1>Post title</h1>
    ${body.media ?? ''}
  </body></html>`
}

// Real responses arrive in chunks, so the head is seen before the body.
function headAndBody(html: string): string[] {
  const index = html.toLowerCase().indexOf('</head>')
  return index < 0 ? [html] : [html.slice(0, index + 7), html.slice(index + 7)]
}

function redditRoutes(embed: string) {
  return (host: string, path: string, method = 'GET'): Route => {
    if (method === 'HEAD') {
      if (host === 'i.redd.it') return { body: '', contentType: 'image/jpeg', headers: { 'content-length': '4096' } }
      if (host === 'v.redd.it') return { body: '', contentType: 'video/mp4', headers: { 'content-length': '4096' } }
      throw new Error(`Unexpected HEAD ${host}${path}`)
    }
    if (path.startsWith('/oembed')) return { body: JSON.stringify({ title: 'Post title' }), contentType: 'application/json' }
    if (host === 'embed.reddit.com') return { body: embed, chunks: headAndBody(embed) }
    throw new Error(`Unexpected request ${host}${path}`)
  }
}

beforeEach(() => {
  resetLinkPreviewCaches()
  state.respond = () => { throw new Error('Unexpected preview request') }
})

describe('link preview extraction', () => {
  it('takes a Reddit image post from the public embed when oEmbed has no thumbnail', async () => {
    state.respond = redditRoutes(redditEmbed({ post: { url: 'https://i.redd.it/qvimf3iww52i1.jpeg', type: 'image' } }))

    await expect(fetchLinkPreview(redditUrl)).resolves.toMatchObject({
      title: 'Post title',
      site: 'Reddit · r/DeepRockGalactic',
      image: 'https://i.redd.it/qvimf3iww52i1.jpeg'
    })
  })

  it('keeps the official Reddit player and a small clip as its visual preview', async () => {
    state.respond = redditRoutes(redditEmbed({
      post: { url: 'https://v.redd.it/id', type: 'video' },
      media: '<shreddit-player poster="https://external-preview.redd.it/blocked.png" preview="https://v.redd.it/id/CMAF_96.mp4" packaged-media-json="{}"></shreddit-player>'
    }))

    const preview = await fetchLinkPreview(redditVideoUrl)
    expect(preview.embed).toBe('https://www.redditmedia.com/mediaembed/1xykni2')
    expect(preview.video).toBe('https://v.redd.it/id/CMAF_96.mp4')
    expect(preview.videoType).toBe('video/mp4')
    expect(preview.image).toBeUndefined()
  })

  it('falls back to the public Reddit archive when the embed page is blocked', async () => {
    state.respond = (host, path, method) => {
      if (method === 'HEAD' && host === 'i.redd.it') return { body: '', contentType: 'image/jpeg', headers: { 'content-length': '4096' } }
      if (path.startsWith('/oembed')) return { body: JSON.stringify({ title: 'Archived image post' }), contentType: 'application/json' }
      if (host === 'embed.reddit.com') return { body: "You've been blocked by network security.", status: 403, contentType: 'text/plain' }
      if (host === 'arctic-shift.photon-reddit.com') return {
        body: JSON.stringify({ data: [{ title: 'Archived image post', url: 'https://i.redd.it/qvimf3iww52i1.jpeg', post_hint: 'image' }] }),
        contentType: 'application/json'
      }
      throw new Error(`Unexpected request ${host}${path}`)
    }

    await expect(fetchLinkPreview(redditUrl)).resolves.toMatchObject({
      title: 'Archived image post',
      image: 'https://i.redd.it/qvimf3iww52i1.jpeg'
    })
  })

  it('takes a video and its preview clip from the archive when the embed is blocked', async () => {
    state.respond = (host, path, method) => {
      if (method === 'HEAD' && host === 'v.redd.it') return { body: '', contentType: 'video/mp4', headers: { 'content-length': '4096' } }
      if (path.startsWith('/oembed')) return { body: JSON.stringify({ title: 'Archived video' }), contentType: 'application/json' }
      if (host === 'embed.reddit.com') return { body: "You've been blocked by network security.", status: 403, contentType: 'text/plain' }
      if (host === 'arctic-shift.photon-reddit.com') return {
        body: JSON.stringify({
          data: [{
            title: 'Archived video',
            url: 'https://v.redd.it/id',
            secure_media: { reddit_video: { scrubber_media_url: 'https://v.redd.it/id/CMAF_96.mp4' } }
          }]
        }),
        contentType: 'application/json'
      }
      throw new Error(`Unexpected request ${host}${path}`)
    }

    const preview = await fetchLinkPreview(redditVideoUrl)
    expect(preview.embed).toBe('https://www.redditmedia.com/mediaembed/1xykni2')
    expect(preview.video).toBe('https://v.redd.it/id/CMAF_96.mp4')
  })

  it('reads metadata from a page whose head is larger than the old 512 KiB limit', async () => {
    const body = `<html><head>${' '.repeat(600 * 1024)}<meta property="og:image" content="https://cdn.example.com/large.jpg"><title>Large page</title></head><body>content</body></html>`
    state.respond = (_host, _path, method) => method === 'HEAD'
      ? { body: '', contentType: 'image/jpeg', headers: { 'content-length': '4096' } }
      : { body, headers: { 'content-length': String(Buffer.byteLength(body)) } }

    await expect(fetchLinkPreview('https://large.example/article')).resolves.toMatchObject({
      title: 'Large page',
      image: 'https://cdn.example.com/large.jpg'
    })
  })

  it('uses a lazy-loaded lead image inside the article when the page has no social metadata', async () => {
    const body = '<html><head><title>Lazy article</title></head><body><main><img class="hero" data-src="https://cdn.example.com/lazy.jpg" alt=""></main></body></html>'
    state.respond = (_host, _path, method) => method === 'HEAD'
      ? { body: '', contentType: 'image/jpeg', headers: { 'content-length': '4096' } }
      : { body, chunks: headAndBody(body) }

    await expect(fetchLinkPreview('https://lazy.example/article')).resolves.toMatchObject({
      title: 'Lazy article',
      image: 'https://cdn.example.com/lazy.jpg'
    })
  })

  it('drops declared media above the size limit but keeps the text card', async () => {
    const body = '<html><head><meta property="og:image" content="https://cdn.example.com/huge.jpg"><title>Huge page</title></head><body></body></html>'
    state.respond = (_host, _path, method) => method === 'HEAD'
      ? { body: '', contentType: 'image/jpeg', headers: { 'content-length': String(9 * 1024 * 1024) } }
      : { body }

    const preview = await fetchLinkPreview('https://huge.example/article')
    expect(preview.title).toBe('Huge page')
    expect(preview.image).toBeUndefined()
  })
})

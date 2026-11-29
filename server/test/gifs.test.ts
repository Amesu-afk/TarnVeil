import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { MEDIA_MAX_BYTES, type GifItem } from '../src/routes/gifs'
import { makeApp, closeApp, registerUser, authHeader, type TestUser } from './helpers'

// Мок Klipy: отдаёт страницу в их формате и запоминает пришедшие URL —
// проверяем и нормализацию ответа, и что прокси правильно строит запросы.
let klipyMock: Server
const klipyRequests: string[] = []
let klipyDelayMs = 0
let klipyUnavailable = false
let klipyMockOrigin = ''

const KLIPY_PAGE = {
  result: true,
  data: {
    data: [
      {
        id: 101,
        title: 'Довольный кот',
        file: {
          hd: { gif: { url: 'https://cdn.klipy.example/cat-hd.gif', width: 480, height: 270 } },
          sm: { webp: { url: 'https://cdn.klipy.example/cat-sm.webp', width: 200, height: 112 } }
        }
      },
      // Элемент без файлов — нормализация должна его отбросить
      { id: 102, title: 'Битый элемент', file: {} }
    ],
    current_page: 1,
    per_page: 24,
    has_next: true
  }
}

describe('GET /gifs (прокси к Klipy)', () => {
  let app: FastifyInstance
  let user: TestUser

  beforeAll(async () => {
    klipyMock = createServer((req, res) => {
      klipyRequests.push(req.url || '')
      if (req.url?.startsWith('/media/')) {
        res.setHeader('Content-Type', 'image/webp')
        res.end('fake-webp')
        return
      }
      const respond = () => {
        if (klipyUnavailable) {
          res.statusCode = 503
          res.end('unavailable')
          return
        }
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(KLIPY_PAGE))
      }
      if (klipyDelayMs) setTimeout(respond, klipyDelayMs)
      else respond()
    })
    await new Promise<void>((resolve) => klipyMock.listen(0, '127.0.0.1', resolve))
    const { port } = klipyMock.address() as AddressInfo
    klipyMockOrigin = `http://127.0.0.1:${port}`
    process.env.KLIPY_API_BASE = klipyMockOrigin

    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    delete process.env.KLIPY_API_KEY
    delete process.env.KLIPY_API_BASE
    await new Promise<void>((resolve) => klipyMock.close(() => resolve()))
    await closeApp(app)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('требует авторизацию', async () => {
    const res = await app.inject({ method: 'GET', url: '/gifs?q=cat' })
    expect(res.statusCode).toBe(401)
  })

  it('без ключа отвечает 503, не трогая Klipy', async () => {
    delete process.env.KLIPY_API_KEY
    const res = await app.inject({ method: 'GET', url: '/gifs?q=cat', headers: authHeader(user) })
    expect(res.statusCode).toBe(503)
    expect(klipyRequests).toHaveLength(0)
  })

  it('поиск: нормализует ответ и отбрасывает элементы без файлов', async () => {
    process.env.KLIPY_API_KEY = 'test-key'
    const res = await app.inject({ method: 'GET', url: '/gifs?q=котики', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { items: GifItem[]; hasNext: boolean }
    expect(body.hasNext).toBe(true)
    expect(body.items).toHaveLength(1)
    expect(body.items[0]).toEqual({
      id: '101',
      title: 'Довольный кот',
      url: 'https://cdn.klipy.example/cat-hd.gif',
      preview: 'https://cdn.klipy.example/cat-sm.webp',
      width: 480,
      height: 270
    })
    // Запрос ушёл на /gifs/search с ключом и закодированным q
    const sent = klipyRequests.at(-1) || ''
    expect(sent).toContain('/api/v1/test-key/gifs/search')
    expect(sent).toContain(`q=${encodeURIComponent('котики')}`)
  })

  it('пустой q идёт в трендовые', async () => {
    process.env.KLIPY_API_KEY = 'test-key'
    const res = await app.inject({ method: 'GET', url: '/gifs', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    expect(klipyRequests.at(-1)).toContain('/gifs/trending')
  })

  it('/gifs/media требует авторизацию до обращения к upstream', async () => {
    const before = klipyRequests.length
    const mediaUrl = encodeURIComponent(`${klipyMockOrigin}/media/unauthorized.webp`)
    const res = await app.inject({ method: 'GET', url: `/gifs/media?url=${mediaUrl}` })
    expect(res.statusCode).toBe(401)
    expect(klipyRequests).toHaveLength(before)
  })

  it('проксирует только разрешённые превью Klipy и отдаёт браузерный кэш', async () => {
    const blocked = await app.inject({
      method: 'GET',
      url: '/gifs/media?url=https%3A%2F%2Fexample.com%2Fimage.webp',
      headers: authHeader(user)
    })
    expect(blocked.statusCode).toBe(400)

    const mediaUrl = encodeURIComponent(`${klipyMockOrigin}/media/cat.webp`)
    const media = await app.inject({ method: 'GET', url: `/gifs/media?url=${mediaUrl}`, headers: authHeader(user) })
    expect(media.statusCode).toBe(200)
    expect(media.headers['content-type']).toContain('image/webp')
    expect(media.headers['cache-control']).toContain('max-age=86400')
    expect(media.body).toBe('fake-webp')
  })

  it('читает mock ReadableStream потоком и отдаёт проверенный Content-Length', async () => {
    const chunks = [Buffer.from('GIF89a'), Buffer.from([0, 1, 2, 3])]
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      }
    })
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(upstream, { headers: { 'content-type': 'image/gif' } })
    )
    vi.stubGlobal('fetch', fetchMock)

    const mediaUrl = encodeURIComponent(`${klipyMockOrigin}/media/streamed.gif`)
    const media = await app.inject({ method: 'GET', url: `/gifs/media?url=${mediaUrl}`, headers: authHeader(user) })
    const expected = Buffer.concat(chunks)

    expect(media.statusCode).toBe(200)
    expect(media.headers['content-type']).toContain('image/gif')
    expect(media.headers['content-length']).toBe(String(expected.length))
    expect(media.rawPayload.equals(expected)).toBe(true)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('отклоняет oversized chunked stream, отменяет его и не отправляет частичный ответ', async () => {
    let cancelled = false
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MEDIA_MAX_BYTES))
        controller.enqueue(new Uint8Array([1]))
        // Намеренно не закрываем: cancel должен дойти до underlying source.
      },
      cancel() {
        cancelled = true
      }
    })
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      new Response(upstream, { headers: { 'content-type': 'image/gif' } })
    )
    vi.stubGlobal('fetch', fetchMock)

    const mediaUrl = encodeURIComponent(`${klipyMockOrigin}/media/oversized.gif`)
    const media = await app.inject({ method: 'GET', url: `/gifs/media?url=${mediaUrl}`, headers: authHeader(user) })

    expect(media.statusCode).toBe(413)
    expect(media.json()).toEqual({ error: 'GIF-превью слишком большое' })
    expect(media.headers['content-type']).toContain('application/json')
    expect(cancelled).toBe(true)
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })

  it('отклоняет oversized Content-Length без чтения тела', async () => {
    let cancelled = false
    let pulls = 0
    const upstream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++
        controller.enqueue(new Uint8Array([1]))
      },
      cancel() {
        cancelled = true
      }
    }, { highWaterMark: 0 })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(upstream, {
      headers: { 'content-type': 'image/gif', 'content-length': String(MEDIA_MAX_BYTES + 1) }
    })))

    const mediaUrl = encodeURIComponent(`${klipyMockOrigin}/media/declared-oversized.gif`)
    const media = await app.inject({ method: 'GET', url: `/gifs/media?url=${mediaUrl}`, headers: authHeader(user) })

    expect(media.statusCode).toBe(413)
    expect(cancelled).toBe(true)
    expect(pulls).toBe(0)
  })

  it('kind=stickers идёт в каталог стикеров, прочие значения — в гифки', async () => {
    process.env.KLIPY_API_KEY = 'test-key'
    const res = await app.inject({ method: 'GET', url: '/gifs?q=привет&kind=stickers', headers: authHeader(user) })
    expect(res.statusCode).toBe(200)
    expect(klipyRequests.at(-1)).toContain('/stickers/search')
    const evil = await app.inject({ method: 'GET', url: '/gifs?q=привет2&kind=../admin', headers: authHeader(user) })
    expect(evil.statusCode).toBe(200)
    expect(klipyRequests.at(-1)).toContain('/gifs/search')
  })

  it('повторный запрос берётся из кэша (Klipy не дёргаем)', async () => {
    process.env.KLIPY_API_KEY = 'test-key'
    const before = klipyRequests.length
    const res1 = await app.inject({ method: 'GET', url: '/gifs?q=кэш-тест', headers: authHeader(user) })
    const res2 = await app.inject({ method: 'GET', url: '/gifs?q=кэш-тест', headers: authHeader(user) })
    expect(res1.statusCode).toBe(200)
    expect(res2.statusCode).toBe(200)
    expect(klipyRequests.length).toBe(before + 1)
    expect(res2.json()).toEqual(res1.json())
    expect(res2.headers['x-gif-cache']).toBe('hit')
    expect(res2.headers['cache-control']).toContain('stale-while-revalidate')
  })

  it('объединяет одинаковые параллельные запросы в один запрос к Klipy', async () => {
    process.env.KLIPY_API_KEY = 'test-key'
    klipyDelayMs = 30
    const before = klipyRequests.length
    try {
      const [res1, res2] = await Promise.all([
        app.inject({ method: 'GET', url: '/gifs?q=параллельный', headers: authHeader(user) }),
        app.inject({ method: 'GET', url: '/gifs?q=параллельный', headers: authHeader(user) })
      ])
      expect(res1.statusCode).toBe(200)
      expect(res2.statusCode).toBe(200)
      expect(klipyRequests.length).toBe(before + 1)
    } finally {
      klipyDelayMs = 0
    }
  })

  it('мгновенно отдаёт последние данные при временном сбое Klipy', async () => {
    process.env.KLIPY_API_KEY = 'test-key'
    const initialNow = Date.now()
    const now = vi.spyOn(Date, 'now').mockReturnValue(initialNow)
    try {
      const first = await app.inject({ method: 'GET', url: '/gifs?q=устаревший', headers: authHeader(user) })
      expect(first.statusCode).toBe(200)

      now.mockReturnValue(initialNow + 6 * 60 * 1000)
      klipyUnavailable = true
      const second = await app.inject({ method: 'GET', url: '/gifs?q=устаревший', headers: authHeader(user) })
      expect(second.statusCode).toBe(200)
      expect(second.headers['x-gif-cache']).toBe('stale')
      expect(second.json()).toEqual(first.json())
    } finally {
      klipyUnavailable = false
      now.mockRestore()
    }
  })
})

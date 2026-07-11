import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { makeApp, closeApp, registerUser, authHeader, type TestUser } from './helpers'

// Мок Klipy: отдаёт страницу в их формате и запоминает пришедшие URL —
// проверяем и нормализацию ответа, и что прокси правильно строит запросы.
let klipyMock: Server
let klipyRequests: string[] = []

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
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(KLIPY_PAGE))
    })
    await new Promise<void>((resolve) => klipyMock.listen(0, '127.0.0.1', resolve))
    const { port } = klipyMock.address() as AddressInfo
    process.env.KLIPY_API_BASE = `http://127.0.0.1:${port}`

    app = await makeApp()
    user = await registerUser(app)
  })

  afterAll(async () => {
    delete process.env.KLIPY_API_KEY
    delete process.env.KLIPY_API_BASE
    await new Promise<void>((resolve) => klipyMock.close(() => resolve()))
    await closeApp(app)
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
    const body = res.json() as { items: any[]; hasNext: boolean }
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
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { authHeader, closeApp, makeApp, registerUser, type TestUser } from './helpers'
import { fetchLinkPreview } from '../src/lib/linkPreview'

vi.mock('../src/lib/linkPreview', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/linkPreview')>(),
  fetchLinkPreview: vi.fn(),
}))
const fetchPreview = vi.mocked(fetchLinkPreview)

describe('link previews during chat reentry', () => {
  let app: FastifyInstance
  let user: TestUser
  const request = (url: string) => app.inject({ method: 'GET', url: '/og-preview?url=' + encodeURIComponent(url), headers: authHeader(user) })

  beforeEach(async () => {
    fetchPreview.mockReset().mockResolvedValue({ title: 'Test article', image: 'https://cdn.example.com/cover.jpg' })
    app = await makeApp()
    user = await registerUser(app)
  })
  afterEach(async () => { await closeApp(app) })

  it('serves already fetched cards across repeated chat opens without exhausting the external fetch budget', async () => {
    const url = `https://example.com/${randomUUID()}`
    for (let index = 0; index < 45; index++) expect((await request(url)).statusCode).toBe(200)
    expect(fetchPreview).toHaveBeenCalledOnce()
  })

  it('still limits new external fetches and returns a usable retry interval', async () => {
    const prefix = `https://example.com/${randomUUID()}/`
    for (let index = 0; index < 30; index++) expect((await request(prefix + index)).statusCode).toBe(200)
    const denied = await request(prefix + 'next')
    expect(denied.statusCode).toBe(429)
    expect(denied.json()).toMatchObject({ code: 'rate_limited' })
    expect(denied.json().retryAfterSec).toBeGreaterThan(0)
    expect(Number(denied.headers['retry-after'])).toBeGreaterThan(0)
    expect(fetchPreview).toHaveBeenCalledTimes(30)
  })

  it('coalesces simultaneous copies of one link into one external fetch', async () => {
    let finish!: (value: { title: string }) => void
    fetchPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const url = `https://example.com/${randomUUID()}`
    const requests = Array.from({ length: 35 }, () => request(url).then(response => response))
    await vi.waitFor(() => expect(fetchPreview).toHaveBeenCalledOnce(), { timeout: 5000 })
    finish({ title: 'Shared preview' })
    const responses = await Promise.all(requests)
    expect(responses.every(response => response.statusCode === 200)).toBe(true)
    expect(fetchPreview).toHaveBeenCalledOnce()
  })

  it('requires authentication even when a preview is cached', async () => {
    const url = `https://example.com/${randomUUID()}`
    expect((await request(url)).statusCode).toBe(200)
    expect((await app.inject({ url: '/og-preview?url=' + encodeURIComponent(url) })).statusCode).toBe(401)
    expect(fetchPreview).toHaveBeenCalledOnce()
  })

  it('does not discard a successful media card when its refresh is temporarily blocked', async () => {
    const url = `https://example.com/${randomUUID()}`
    const first = await request(url)
    const time = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(time + 11 * 60_000)
    try {
      fetchPreview.mockResolvedValueOnce({ title: 'Unavailable', unavailable: 'restricted' })
      expect((await request(url)).json()).toEqual(first.json())
      vi.mocked(Date.now).mockReturnValue(time + 13 * 60_000)
      fetchPreview.mockRejectedValueOnce(new Error('Provider temporarily unavailable'))
      expect((await request(url)).json()).toEqual(first.json())
    } finally { vi.restoreAllMocks() }
  })

  // Битая ссылка в открытой истории не должна стоить внешнего запроса на каждый
  // вход в чат: серверный негативный кэш гасит повторы на несколько минут.
  it('remembers a failed fetch instead of retrying it on every chat open', async () => {
    const url = `https://example.com/${randomUUID()}`
    fetchPreview.mockRejectedValueOnce(new Error('DNS lookup timed out'))
    expect((await request(url)).statusCode).toBe(200)
    expect((await request(url)).statusCode).toBe(200)
    expect(fetchPreview).toHaveBeenCalledOnce()
  })
})

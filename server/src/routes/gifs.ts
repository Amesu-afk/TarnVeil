import type { FastifyInstance } from 'fastify'
import { requireActiveUser } from '../lib/requireActiveUser'

// Поиск гифок через Klipy (klipy.com). Клиент ходит на наш /gifs, а не на Klipy напрямую:
// API-ключ живёт только на сервере (env KLIPY_API_KEY), плюс общий кэш экономит квоту ключа.
// Env читаем в обработчике, а не на уровне модуля: тесты подставляют KLIPY_API_BASE
// (локальный мок вместо реального API) уже после импорта приложения.
const PER_PAGE = 24 // у Klipy минимум 8, максимум 50
const SEARCH_CACHE_TTL = 5 * 60 * 1000
const TRENDING_CACHE_TTL = 15 * 60 * 1000
const STALE_TTL = 6 * 60 * 60 * 1000
const CACHE_MAX = 200
const UPSTREAM_TIMEOUT = 6000
const MEDIA_TIMEOUT = 8000
const MEDIA_MAX_BYTES = 5 * 1024 * 1024

export type GifItem = {
  id: string
  title: string
  url: string // полноразмерная .gif — она уезжает в текст сообщения
  preview: string // маленький вариант для сетки пикера
  width: number
  height: number
}

type GifPage = { items: GifItem[]; hasNext: boolean }

type CacheEntry = { freshUntil: number; staleUntil: number; data: GifPage }

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<GifPage>>()

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null
}

function allowedMediaUrl(raw: string): URL | null {
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' && url.hostname === 'static.klipy.com') return url

    // Local Klipy mock used by the route tests. KLIPY_API_BASE is not set in
    // production, so arbitrary and internal hosts remain unavailable.
    const testBase = process.env.KLIPY_API_BASE
    if (testBase && url.origin === new URL(testBase).origin) return url
  } catch {
    // Invalid URLs are rejected below.
  }
  return null
}

// Достаёт первый доступный вариант файла: у Klipy item.file устроен как
// { hd: { gif: {url,width,height}, webp: {...} }, md: {...}, sm: {...}, xs: {...} }.
// Формат ответа не задокументирован жёстко, поэтому обходим варианты защитно.
function pickVariant(
  file: unknown,
  sizes: string[],
  formats: string[]
): { url: string; width: number; height: number } | null {
  const fileRecord = asRecord(file)
  if (!fileRecord) return null
  for (const size of sizes) {
    const sizeRecord = asRecord(fileRecord[size])
    for (const format of formats) {
      const v = asRecord(sizeRecord?.[format])
      // http допускаем ради локального мока в тестах; реальный Klipy отдаёт только https
      if (typeof v?.url === 'string' && /^https?:\/\//.test(v.url)) {
        return { url: v.url.slice(0, 2048), width: Number(v.width) || 0, height: Number(v.height) || 0 }
      }
    }
  }
  // Запасной случай: форматы лежат прямо в file, без вложенности по размерам
  for (const format of formats) {
    const v = asRecord(fileRecord[format])
    if (typeof v?.url === 'string' && v.url.startsWith('https://')) {
      return { url: v.url.slice(0, 2048), width: Number(v.width) || 0, height: Number(v.height) || 0 }
    }
  }
  return null
}

function normalizeItem(item: unknown): GifItem | null {
  const itemRecord = asRecord(item)
  if (!itemRecord) return null
  // Полный размер берём именно в .gif: он универсально рендерится <img> у всех получателей,
  // а клиентский renderContent узнаёт гифку по расширению в ссылке.
  const full = pickVariant(itemRecord.file, ['hd', 'md', 'sm'], ['gif'])
  if (!full) return null
  const preview = pickVariant(itemRecord.file, ['sm', 'xs', 'md'], ['webp', 'gif', 'jpg']) || full
  return {
    id: String(itemRecord.id ?? full.url),
    title: typeof itemRecord.title === 'string' ? itemRecord.title.slice(0, 200) : '',
    url: full.url,
    preview: preview.url,
    width: full.width,
    height: full.height
  }
}

async function fetchPage(url: string): Promise<GifPage> {
  const res = await fetch(url, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = asRecord(await res.json())
  const data = asRecord(body?.data)
  const raw = data?.data
  if (!data || !Array.isArray(raw)) throw new Error('Unexpected GIF response')
  return {
    items: raw.map(normalizeItem).filter((item): item is GifItem => item !== null),
    hasNext: Boolean(data.has_next)
  }
}

// Одинаковые холодные запросы от нескольких клиентов не должны одновременно
// дёргать Klipy. Один запрос обновляет общий кэш, остальные ждут тот же Promise.
function refreshPage(cacheKey: string, url: string, freshTtl: number): Promise<GifPage> {
  const pending = inFlight.get(cacheKey)
  if (pending) return pending

  const request = fetchPage(url)
    .then((data) => {
      const now = Date.now()
      if (cache.size >= CACHE_MAX && !cache.has(cacheKey)) cache.delete(cache.keys().next().value as string)
      cache.set(cacheKey, {
        freshUntil: now + freshTtl,
        staleUntil: now + STALE_TTL,
        data
      })
      return data
    })
    .finally(() => inFlight.delete(cacheKey))
  inFlight.set(cacheKey, request)
  return request
}

export async function gifRoutes(app: FastifyInstance) {
  // Mobile networks and WebViews occasionally fail to reach Klipy's CDN even
  // after the search request itself succeeded. The client uses this narrow
  // proxy only as a fallback. Redirects, non-provider hosts and large files
  // are rejected so the endpoint cannot be used as a general-purpose proxy.
  app.get('/gifs/media', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { url: raw = '' } = request.query as { url?: string }
    const url = allowedMediaUrl(raw)
    if (!url) return reply.code(400).send({ error: 'Недопустимый адрес GIF-превью' })

    try {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(MEDIA_TIMEOUT)
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      if (!['image/gif', 'image/webp', 'image/jpeg', 'image/png'].includes(contentType)) {
        return reply.code(415).send({ error: 'Неподдерживаемый формат GIF-превью' })
      }

      const declaredSize = Number(response.headers.get('content-length')) || 0
      if (declaredSize > MEDIA_MAX_BYTES) return reply.code(413).send({ error: 'GIF-превью слишком большое' })
      const body = Buffer.from(await response.arrayBuffer())
      if (body.length > MEDIA_MAX_BYTES) return reply.code(413).send({ error: 'GIF-превью слишком большое' })

      return reply
        .header('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800')
        .header('X-Content-Type-Options', 'nosniff')
        .type(contentType)
        .send(body)
    } catch {
      return reply.code(502).send({ error: 'Превью сейчас недоступно' })
    }
  })
  // GET /gifs?q=котики&page=1&kind=stickers — поиск; пустой q — трендовые.
  // kind=gifs (по умолчанию) или stickers — у Klipy это два одинаковых по формату каталога.
  app.get('/gifs', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const key = process.env.KLIPY_API_KEY
    if (!key) return reply.code(503).send({ error: 'GIF-поиск не настроен на сервере' })

    const { q = '', page = '1', kind = 'gifs' } = request.query as { q?: string; page?: string; kind?: string }
    const catalog = kind === 'stickers' ? 'stickers' : 'gifs'
    const query = q.trim().slice(0, 100)
    const pageNum = Math.min(50, Math.max(1, parseInt(page, 10) || 1))

    const cacheKey = `${catalog}|${query}|${pageNum}`
    const cached = cache.get(cacheKey)
    const now = Date.now()
    const freshTtl = query ? SEARCH_CACHE_TTL : TRENDING_CACHE_TTL
    const browserTtl = Math.floor(freshTtl / 1000)
    const sendPage = (data: GifPage, cacheState: 'hit' | 'stale' | 'miss') => reply
      .header('Cache-Control', `private, max-age=${browserTtl}, stale-while-revalidate=3600`)
      .header('X-Gif-Cache', cacheState)
      .send(data)

    if (cached?.freshUntil && cached.freshUntil > now) return sendPage(cached.data, 'hit')

    // rating=pg-13 — контент-фильтр Klipy (как у Discord по умолчанию)
    const base = process.env.KLIPY_API_BASE || 'https://api.klipy.com'
    const params = `page=${pageNum}&per_page=${PER_PAGE}&rating=pg-13`
    const url = query
      ? `${base}/api/v1/${key}/${catalog}/search?q=${encodeURIComponent(query)}&${params}`
      : `${base}/api/v1/${key}/${catalog}/trending?${params}`

    // Просроченные тренды/результаты показываем сразу и обновляем в фоне. Временная
    // недоступность Klipy больше не превращает уже работавший пикер в пустую панель.
    if (cached?.staleUntil && cached.staleUntil > now) {
      void refreshPage(cacheKey, url, freshTtl).catch(() => undefined)
      return sendPage(cached.data, 'stale')
    }

    try {
      return sendPage(await refreshPage(cacheKey, url, freshTtl), 'miss')
    } catch {
      // Текст ошибки без деталей: URL содержит ключ, наружу его не отдаём
      return reply.code(502).send({ error: 'GIF-сервис сейчас недоступен' })
    }
  })
}

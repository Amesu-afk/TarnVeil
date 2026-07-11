import type { FastifyInstance } from 'fastify'
import { requireActiveUser } from '../lib/requireActiveUser'

// Поиск гифок через Klipy (klipy.com). Клиент ходит на наш /gifs, а не на Klipy напрямую:
// API-ключ живёт только на сервере (env KLIPY_API_KEY), плюс общий кэш экономит квоту ключа.
// Env читаем в обработчике, а не на уровне модуля: тесты подставляют KLIPY_API_BASE
// (локальный мок вместо реального API) уже после импорта приложения.
const PER_PAGE = 24 // у Klipy минимум 8, максимум 50
const CACHE_TTL = 5 * 60 * 1000
const CACHE_MAX = 200

export type GifItem = {
  id: string
  title: string
  url: string // полноразмерная .gif — она уезжает в текст сообщения
  preview: string // маленький вариант для сетки пикера
  width: number
  height: number
}

type GifPage = { items: GifItem[]; hasNext: boolean }

const cache = new Map<string, { expiresAt: number; data: GifPage }>()

// Достаёт первый доступный вариант файла: у Klipy item.file устроен как
// { hd: { gif: {url,width,height}, webp: {...} }, md: {...}, sm: {...}, xs: {...} }.
// Формат ответа не задокументирован жёстко, поэтому обходим варианты защитно.
function pickVariant(
  file: Record<string, any> | undefined,
  sizes: string[],
  formats: string[]
): { url: string; width: number; height: number } | null {
  if (!file || typeof file !== 'object') return null
  for (const size of sizes) {
    for (const format of formats) {
      const v = file?.[size]?.[format]
      // http допускаем ради локального мока в тестах; реальный Klipy отдаёт только https
      if (v && typeof v.url === 'string' && /^https?:\/\//.test(v.url)) {
        return { url: v.url.slice(0, 2048), width: Number(v.width) || 0, height: Number(v.height) || 0 }
      }
    }
  }
  // Запасной случай: форматы лежат прямо в file, без вложенности по размерам
  for (const format of formats) {
    const v = file?.[format]
    if (v && typeof v.url === 'string' && v.url.startsWith('https://')) {
      return { url: v.url.slice(0, 2048), width: Number(v.width) || 0, height: Number(v.height) || 0 }
    }
  }
  return null
}

function normalizeItem(item: any): GifItem | null {
  // Полный размер берём именно в .gif: он универсально рендерится <img> у всех получателей,
  // а клиентский renderContent узнаёт гифку по расширению в ссылке.
  const full = pickVariant(item?.file, ['hd', 'md', 'sm'], ['gif'])
  if (!full) return null
  const preview = pickVariant(item?.file, ['sm', 'xs', 'md'], ['webp', 'gif', 'jpg']) || full
  return {
    id: String(item?.id ?? full.url),
    title: typeof item?.title === 'string' ? item.title.slice(0, 200) : '',
    url: full.url,
    preview: preview.url,
    width: full.width,
    height: full.height
  }
}

export async function gifRoutes(app: FastifyInstance) {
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
    if (cached && cached.expiresAt > Date.now()) return reply.send(cached.data)

    // rating=pg-13 — контент-фильтр Klipy (как у Discord по умолчанию)
    const base = process.env.KLIPY_API_BASE || 'https://api.klipy.com'
    const params = `page=${pageNum}&per_page=${PER_PAGE}&rating=pg-13`
    const url = query
      ? `${base}/api/v1/${key}/${catalog}/search?q=${encodeURIComponent(query)}&${params}`
      : `${base}/api/v1/${key}/${catalog}/trending?${params}`

    let body: any
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      body = await res.json()
    } catch {
      // Текст ошибки без деталей: URL содержит ключ, наружу его не отдаём
      return reply.code(502).send({ error: 'GIF-сервис сейчас недоступен' })
    }

    const raw: any[] = Array.isArray(body?.data?.data) ? body.data.data : []
    const data: GifPage = {
      items: raw.map(normalizeItem).filter((item): item is GifItem => item !== null),
      hasNext: !!body?.data?.has_next
    }

    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string)
    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL, data })
    return reply.send(data)
  })
}

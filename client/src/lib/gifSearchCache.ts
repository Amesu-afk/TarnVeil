import { api } from './net/api'
import type { GifKind, SavedGif } from './mediaPrefs'

export type GifPage = { items: SavedGif[]; hasNext: boolean }

type CacheEntry = {
  data: GifPage
  freshUntil: number
  staleUntil: number
}

const FRESH_TTL_MS = 10 * 60 * 1000
const STALE_TTL_MS = 6 * 60 * 60 * 1000
const CACHE_MAX = 80
const STORAGE_PREFIX = 'tv:media:trending:v1:'

// Кэш живёт на уровне модуля, поэтому не исчезает при закрытии пикера. Одинаковые
// параллельные запросы (предзагрузка + открытие вкладки) используют один Promise.
const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<GifPage>>()

function pageKey(kind: GifKind, query: string, page: number): string {
  return `${kind}|${query.trim().toLocaleLowerCase()}|${page}`
}

function storageKey(kind: GifKind): string {
  return `${STORAGE_PREFIX}${kind}`
}

function readStoredTrending(kind: GifKind): CacheEntry | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const parsed = JSON.parse(sessionStorage.getItem(storageKey(kind)) || 'null') as CacheEntry | null
    if (!parsed || !Array.isArray(parsed.data?.items) || parsed.staleUntil <= Date.now()) return null
    return parsed
  } catch {
    return null
  }
}

function readEntry(kind: GifKind, query: string, page: number): CacheEntry | null {
  const key = pageKey(kind, query, page)
  const memory = cache.get(key)
  if (memory) return memory
  if (query.trim() || page !== 1) return null
  const stored = readStoredTrending(kind)
  if (stored) cache.set(key, stored)
  return stored
}

function storeEntry(kind: GifKind, query: string, page: number, data: GifPage): GifPage {
  const now = Date.now()
  const entry: CacheEntry = {
    data,
    freshUntil: now + FRESH_TTL_MS,
    staleUntil: now + STALE_TTL_MS,
  }
  const key = pageKey(kind, query, page)
  if (cache.size >= CACHE_MAX && !cache.has(key)) cache.delete(cache.keys().next().value as string)
  cache.set(key, entry)
  if (!query.trim() && page === 1 && typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.setItem(storageKey(kind), JSON.stringify(entry))
    } catch {
      // Переполненный или запрещённый sessionStorage не должен ломать пикер.
    }
  }
  return data
}

function refreshPage(query: string, page: number, token: string, kind: GifKind): Promise<GifPage> {
  const key = pageKey(kind, query, page)
  const pending = inFlight.get(key)
  if (pending) return pending

  const request = api.searchGifs(query, page, token, kind)
    .then((data) => storeEntry(kind, query, page, data))
    .finally(() => inFlight.delete(key))
  inFlight.set(key, request)
  return request
}

// Свежий результат возвращается сразу. Устаревший, но ещё пригодный результат
// тоже показываем без ожидания, одновременно обновляя его в фоне. Это оставляет
// пользователю последние рабочие GIF/стикеры даже при кратком сбое Klipy.
export function loadGifPage(query: string, page: number, token: string, kind: GifKind): Promise<GifPage> {
  const cached = readEntry(kind, query, page)
  const now = Date.now()
  if (cached?.freshUntil && cached.freshUntil > now) return Promise.resolve(cached.data)
  if (cached?.staleUntil && cached.staleUntil > now) {
    void refreshPage(query, page, token, kind).catch(() => undefined)
    return Promise.resolve(cached.data)
  }
  return refreshPage(query, page, token, kind)
}

// Пикер сначала открывается на эмодзи — используем это время, чтобы заранее
// запросить первые страницы GIF и стикеров. При переходе на вкладку запрос уже
// завершён или хотя бы находится в полёте и не будет продублирован.
export function prefetchTrendingMedia(token: string): void {
  void loadGifPage('', 1, token, 'gifs').catch(() => undefined)
  void loadGifPage('', 1, token, 'stickers').catch(() => undefined)
}

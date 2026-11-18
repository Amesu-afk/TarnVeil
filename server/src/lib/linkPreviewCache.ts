import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { LinkPreviewData } from './linkPreview'

type Entry = { freshUntil: number; staleUntil: number; data: LinkPreviewData }
const FRESH_TTL = 10 * 60 * 1000
// Пустая/ограниченная карточка и повтор после сбоя живут дольше минуты: иначе
// несколько битых ссылок в открытой истории бесконечно жгут общий бюджет внешних
// запросов, и превью перестают получать все остальные диалоги.
const RETRY_TTL = 5 * 60 * 1000
const STALE_TTL = 24 * 60 * 60 * 1000
const MAX_ENTRIES = 500
const hasMedia = (data: LinkPreviewData) => !!(data.image || data.video || data.embed)

// Keep the last successful media card through transient provider failures and
// server restarts. Store only bounded metadata, never page bodies or media files.
export class LinkPreviewCache {
  private entries = new Map<string, Entry>()
  private loading?: Promise<void>
  private writing = Promise.resolve()

  constructor(private file?: string, private now = () => Date.now()) {}

  ready(): Promise<void> {
    return this.loading ??= this.load()
  }

  private async load(): Promise<void> {
    if (!this.file) return
    try {
      if ((await stat(this.file)).size > 4 * 1024 * 1024) return
      const records: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (!Array.isArray(records)) return
      for (const record of records.slice(-MAX_ENTRIES)) {
        if (!Array.isArray(record) || record.length !== 2) continue
        const [key, entry] = record as [unknown, Partial<Entry> | null]
        if (typeof key !== 'string' || key.length > 2200 || !entry || typeof entry !== 'object') continue
        if (typeof entry.freshUntil !== 'number' || typeof entry.staleUntil !== 'number' || !Number.isFinite(entry.freshUntil) || !Number.isFinite(entry.staleUntil) || entry.staleUntil <= this.now() || entry.staleUntil > this.now() + STALE_TTL || entry.freshUntil > entry.staleUntil) continue
        const data = entry.data
        if (!data || typeof data !== 'object' || !hasMedia(data)) continue
        const limits = { title: 300, description: 1000, image: 2048, imageLayout: 9, video: 2048, videoType: 50, embed: 2048, site: 100 }
        if (Object.entries(data).some(([name, value]) => !(name in limits) || typeof value !== 'string' || value.length > limits[name as keyof typeof limits])) continue
        if (data.embed && !/^https:\/\/www\.redditmedia\.com\/mediaembed\/[a-z0-9]+$/i.test(data.embed)) continue
        if (data.imageLayout && data.imageLayout !== 'thumbnail') continue
        this.entries.set(key, entry as Entry)
      }
    } catch { /* Missing/corrupt cache is a cold start, not an API failure. */ }
  }

  fresh(key: string): LinkPreviewData | undefined {
    const entry = this.entries.get(key)
    return entry && entry.freshUntil > this.now() && entry.staleUntil > this.now() ? entry.data : undefined
  }

  stale(key: string): LinkPreviewData | undefined {
    const entry = this.entries.get(key)
    return entry && entry.staleUntil > this.now() && hasMedia(entry.data) ? entry.data : undefined
  }

  async put(key: string, incoming: LinkPreviewData): Promise<LinkPreviewData> {
    const now = this.now()
    const previous = this.entries.get(key)
    const retained = !hasMedia(incoming) && previous && previous.staleUntil > now && hasMedia(previous.data)
    const data = retained ? previous.data : incoming
    const ttl = retained || incoming.unavailable || !incoming.description && !hasMedia(incoming) ? RETRY_TTL : FRESH_TTL
    const staleUntil = retained ? previous.staleUntil : now + (hasMedia(data) ? STALE_TTL : ttl)
    const entry: Entry = { data, freshUntil: Math.min(now + ttl, staleUntil), staleUntil }
    this.entries.delete(key)
    this.entries.set(key, entry)
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value as string)
    if (hasMedia(incoming)) await this.persist()
    return data
  }

  private persist(): Promise<void> {
    if (!this.file) return Promise.resolve()
    const file = this.file
    const records = [...this.entries].filter(([, entry]) => hasMedia(entry.data) && entry.staleUntil > this.now())
    // Undefined optional fields are omitted by JSON serialization.
    const body = JSON.stringify(records)
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file + '.tmp', body, { mode: 0o600 })
      await rename(file + '.tmp', file)
    }).catch(() => {})
    return this.writing
  }
}

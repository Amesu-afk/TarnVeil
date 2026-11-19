import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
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
//
// Файл — JSONL: одна запись на строку. Новый успешный ответ дописывается в конец,
// а не переписывает все 500 карточек. Раз в ~1000 записей файл компактится, и
// битые/устаревшие строки исчезают. Старый формат (один JSON-массив) читается и
// при первой записи переписывается в JSONL.
export class LinkPreviewCache {
  private entries = new Map<string, Entry>()
  private loading?: Promise<void>
  private writing = Promise.resolve()
  private persistedLines = 0
  private legacyFormat = false

  constructor(private file?: string, private now = () => Date.now()) {}

  ready(): Promise<void> {
    return this.loading ??= this.load()
  }

  private async load(): Promise<void> {
    if (!this.file) return
    try {
      if ((await stat(this.file)).size > 4 * 1024 * 1024) return
      const text = await readFile(this.file, 'utf8')
      if (!text.trim()) return
      let records: unknown[] = []
      let whole: unknown
      let wholeParsed = false
      try {
        whole = JSON.parse(text)
        wholeParsed = true
      } catch {
        wholeParsed = false
      }
      // JSONL тоже начинается с «[», поэтому сначала пробуем разобрать файл
      // целиком. Успех и первый элемент-строка — это одна JSONL-запись; успех
      // с первым элементом-массивом — старый формат «один JSON-массив».
      if (wholeParsed && Array.isArray(whole) && Array.isArray(whole[0])) {
        records = whole
        this.legacyFormat = true
      } else if (wholeParsed && Array.isArray(whole) && typeof whole[0] === 'string') {
        records = [whole]
        this.persistedLines = 1
      } else {
        for (const line of text.split('\n')) {
          if (!line.trim()) continue
          try {
            records.push(JSON.parse(line) as unknown)
          } catch {
            // Оборванная последняя строка после падения — не повод терять кэш.
          }
        }
        this.persistedLines = records.length
      }
      for (const record of records.slice(-MAX_ENTRIES)) {
        const parsed = this.parseRecord(record)
        if (parsed) this.entries.set(parsed[0], parsed[1])
      }
    } catch { /* Missing/corrupt cache is a cold start, not an API failure. */ }
  }

  private parseRecord(record: unknown): [string, Entry] | null {
    if (!Array.isArray(record) || record.length !== 2) return null
    const [key, entry] = record as [unknown, Partial<Entry> | null]
    if (typeof key !== 'string' || key.length > 2200 || !entry || typeof entry !== 'object') return null
    if (typeof entry.freshUntil !== 'number' || typeof entry.staleUntil !== 'number' || !Number.isFinite(entry.freshUntil) || !Number.isFinite(entry.staleUntil) || entry.staleUntil <= this.now() || entry.staleUntil > this.now() + STALE_TTL || entry.freshUntil > entry.staleUntil) return null
    const data = entry.data
    if (!data || typeof data !== 'object' || !hasMedia(data)) return null
    const limits = { title: 300, description: 1000, image: 2048, imageLayout: 9, video: 2048, videoType: 50, embed: 2048, site: 100 }
    if (Object.entries(data).some(([name, value]) => !(name in limits) || typeof value !== 'string' || value.length > limits[name as keyof typeof limits])) return null
    if (data.embed && !/^https:\/\/www\.redditmedia\.com\/mediaembed\/[a-z0-9]+$/i.test(data.embed)) return null
    if (data.imageLayout && data.imageLayout !== 'thumbnail') return null
    return [key, entry as Entry]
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
    if (hasMedia(incoming)) await this.persist(key, entry)
    return data
  }

  private persist(key: string, entry: Entry): Promise<void> {
    if (!this.file) return Promise.resolve()
    const file = this.file
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(file), { recursive: true })
        if (this.legacyFormat) {
          await this.compact(file)
          this.legacyFormat = false
        } else {
          // Одна строка — одна карточка; всё остальное в файле не трогаем.
          await appendFile(file, `${JSON.stringify([key, entry])}\n`, { mode: 0o600 })
          this.persistedLines += 1
          if (this.persistedLines > MAX_ENTRIES * 2) await this.compact(file)
        }
      })
      .catch(() => {})
    return this.writing
  }

  private async compact(file: string): Promise<void> {
    const records = [...this.entries].filter(([, entry]) => hasMedia(entry.data) && entry.staleUntil > this.now())
    const body = records.map((record) => JSON.stringify(record)).join('\n')
    await writeFile(file + '.tmp', body ? `${body}\n` : '', { mode: 0o600 })
    await rename(file + '.tmp', file)
    this.persistedLines = records.length
  }
}

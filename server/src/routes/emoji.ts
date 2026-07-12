import type { FastifyInstance } from 'fastify'
import { join } from 'path'
import { existsSync, mkdirSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'

// Картинки эмодзи Apple-стиля (пакет emoji-datasource-apple) раздаём со своего домена,
// а не с cdn.jsdelivr.net напрямую: у части пользователей CDN недоступен или еле отвечает
// (блокировки, битый IPv6) — клиент тогда молча откатывался на системные глифы, и
// «новые» эмодзи не было видно вовсе. Сервер скачивает картинку один раз, кэширует на
// диске (emoji-cache/, вне git — как uploads/) и дальше отдаёт сам с immutable-кэшем.
// Без авторизации: содержимое публичное и одинаковое для всех, а проверка юзера ходила
// бы в БД на каждую из десятков картинок при первом открытии пикера.
const EMOJI_CACHE_DIR = join(process.cwd(), 'emoji-cache')
const CDN_BASES = [
  'https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/',
  'https://unpkg.com/emoji-datasource-apple@15.1.2/img/apple/64/',
]
// Имя файла — кодпоинты последовательности через дефис: "1f600.png", "2764-fe0f.png"
const NAME_RE = /^[0-9a-f]{2,6}(-[0-9a-f]{2,6}){0,10}\.png$/
const PNG_MAGIC = 0x89504e47

// Известные «промахи» (последовательности без картинки в наборе) держим в памяти,
// чтобы не ходить на CDN при каждом рендере. С кэп-лимитом — имена приходят извне.
const missing = new Set<string>()
const MISSING_MAX = 5000

export async function emojiRoutes(app: FastifyInstance) {
  if (!existsSync(EMOJI_CACHE_DIR)) mkdirSync(EMOJI_CACHE_DIR, { recursive: true })

  // Отдельный, высокий лимит: это статические картинки с диска, а при первом открытии
  // пикера браузер разом тянет десятки штук. Общий потолок 600/мин на IP (тем более за
  // NAT/мобильным оператором с общим адресом) иначе упирался бы и эмодзи 429-ились бы в
  // системный глиф. В браузере кэш immutable — повторные визиты сервер не дёргают.
  app.get('/emoji/:file', { config: { rateLimit: { max: 3000, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { file } = request.params as { file: string }
    if (!NAME_RE.test(file)) return reply.code(400).send()
    // 404 тоже кэшируем в браузере — клиент показывает системный глиф и не переспрашивает
    if (missing.has(file)) return reply.code(404).header('Cache-Control', 'public, max-age=86400').send()

    const path = join(EMOJI_CACHE_DIR, file)
    let buf: Buffer | null = null
    try {
      buf = await readFile(path)
    } catch {
      buf = null
    }

    if (!buf) {
      for (const base of CDN_BASES) {
        try {
          const res = await fetch(base + file, { signal: AbortSignal.timeout(8000) })
          if (res.status === 404) {
            if (missing.size >= MISSING_MAX) missing.clear()
            missing.add(file)
            return reply.code(404).header('Cache-Control', 'public, max-age=86400').send()
          }
          if (!res.ok) continue
          const candidate = Buffer.from(await res.arrayBuffer())
          // Проверяем PNG-сигнатуру: HTML-заглушка CDN не должна закэшироваться как картинка
          if (candidate.length < 8 || candidate.readUInt32BE(0) !== PNG_MAGIC) continue
          buf = candidate
          writeFile(path, buf).catch(() => {})
          break
        } catch {
          /* CDN не ответил — пробуем следующий */
        }
      }
      if (!buf) return reply.code(502).send()
    }

    return reply
      .header('Content-Type', 'image/png')
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .send(buf)
  })
}

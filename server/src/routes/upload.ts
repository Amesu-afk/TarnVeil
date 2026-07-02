import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { createWriteStream, existsSync, mkdirSync } from 'fs'
import { unlink, stat } from 'fs/promises'
import { extname, join } from 'path'
import { pipeline } from 'stream/promises'
import { getUserFromHeader } from '../lib/auth'

// Папка с загруженными файлами: server/uploads. Путь строим от process.cwd() (pm2/npm
// всегда запускают отсюда — cwd сервера), а не от import.meta.url этого файла: esbuild
// собирает весь сервер в один dist/index.js, и путь "относительно своего файла" после
// бандлинга съезжает на глубину входной точки, а не этого модуля.
export const UPLOAD_DIR = join(process.cwd(), 'uploads')

// Безопасное расширение из исходного имени: только буквы/цифры, максимум 10 символов.
function safeExt(filename: string): string {
  const ext = extname(filename).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ext ? '.' + ext.slice(0, 10) : ''
}

export async function uploadRoutes(app: FastifyInstance) {
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true })

  // Загрузка одного файла (multipart). Возвращает метаданные — клиент потом
  // прикрепит их к сообщению через сокет (см. socket.ts → send_message).
  // Лимит частоты загрузок на клиента (IP) — чтобы нельзя было забить диск массой файлов.
  // Неиспользуемые файлы дополнительно подчищает фоновая уборка (lib/uploadCleanup).
  app.post('/upload', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const data = await request.file()
    if (!data) return reply.code(400).send({ error: 'Файл не получен' })

    const filename = randomBytes(16).toString('hex') + safeExt(data.filename)
    const dest = join(UPLOAD_DIR, filename)

    try {
      await pipeline(data.file, createWriteStream(dest))
    } catch {
      await unlink(dest).catch(() => {})
      return reply.code(500).send({ error: 'Не удалось сохранить файл' })
    }

    // Превышен лимит размера — @fastify/multipart обрезает поток и ставит truncated
    if (data.file.truncated) {
      await unlink(dest).catch(() => {})
      return reply.code(413).send({ error: 'Файл слишком большой (максимум 10 МБ)' })
    }

    const { size } = await stat(dest)
    return reply.send({
      url: `/uploads/${filename}`,
      name: data.filename,
      type: data.mimetype,
      size
    })
  })
}

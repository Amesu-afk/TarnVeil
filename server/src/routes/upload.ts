import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { createWriteStream, existsSync, mkdirSync } from 'fs'
import { unlink, stat } from 'fs/promises'
import { dirname, extname, join } from 'path'
import { fileURLToPath } from 'url'
import { pipeline } from 'stream/promises'
import { getUserFromHeader } from '../lib/auth'

// Папка с загруженными файлами: server/uploads (этот файл — server/src/routes/upload.ts).
// Раздаётся наружу по /uploads/<имя> через @fastify/static (см. index.ts).
export const UPLOAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads')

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

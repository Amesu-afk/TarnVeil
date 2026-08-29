import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { createWriteStream, existsSync, mkdirSync } from 'fs'
import { unlink, stat } from 'fs/promises'
import { extname, join } from 'path'
import { pipeline } from 'stream/promises'
import { requireActiveUser } from '../lib/requireActiveUser'
import { signUploadUrl } from '../lib/auth'

// Папка с загруженными файлами: server/uploads. Путь строим от process.cwd() (pm2/npm
// всегда запускают отсюда — cwd сервера), а не от import.meta.url этого файла: esbuild
// собирает весь сервер в один dist/index.js, и путь "относительно своего файла" после
// бандлинга съезжает на глубину входной точки, а не этого модуля.
export const UPLOAD_DIR = join(process.cwd(), 'uploads')

// Единственный источник правды по размеру вложения: тем же числом ограничивается
// multipart в app.ts и им же формулируется текст ошибки ниже. Аватары/иконки режутся
// строже (5 МБ) на клиенте — сервер про их назначение не знает, /upload общий.
export const MAX_UPLOAD_MB = 50
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024

// Безопасное расширение из исходного имени: только буквы/цифры, максимум 10 символов.
function safeExt(filename: string): string {
  const ext = extname(filename).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ext ? '.' + ext.slice(0, 10) : ''
}

export async function uploadRoutes(app: FastifyInstance) {
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true })

  // Загрузка одного файла (multipart). Возвращает метаданные — клиент потом
  // прикрепит их к сообщению (socket/directMessages.ts, socket/groupDirectMessages.ts)
  // или к посту обсуждения (routes/discussions.ts).
  // Лимит частоты загрузок на клиента (IP) — чтобы нельзя было забить диск массой файлов.
  // Неиспользуемые файлы дополнительно подчищает фоновая уборка (lib/uploadCleanup).
  app.post('/upload', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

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
      return reply.code(413).send({ error: `Файл слишком большой (максимум ${MAX_UPLOAD_MB} МБ)` })
    }

    const { size } = await stat(dest)
    // url несёт подпись загрузки (?u=) — прикрепить файл к сообщению или поставить
    // аватаркой сможет только сам загрузивший (см. sanitizeAttachment/acceptUploadUrl).
    return reply.send({
      url: signUploadUrl(filename, user.userId),
      name: data.filename,
      type: data.mimetype,
      size
    })
  })
}

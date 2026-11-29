import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, statfs } from 'node:fs'
import { stat, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { requireActiveUser } from '../lib/requireActiveUser'
import { RollingByteQuota, type QuotaAllowed } from '../lib/rollingByteQuota'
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

function envPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name])
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

// Процессные ограничения ресурсов. Переопределяются env без правки кода; значения по
// умолчанию — 2 GiB на пользователя за 24 ч и запас 1 GiB плюс максимальный файл.
export const UPLOAD_QUOTA_BYTES = envPositiveInt('UPLOAD_QUOTA_BYTES', 2 * 1024 * 1024 * 1024)
export const UPLOAD_QUOTA_WINDOW_MS = envPositiveInt('UPLOAD_QUOTA_WINDOW_MS', 24 * 60 * 60 * 1000)
export const UPLOAD_DISK_RESERVE_BYTES = envPositiveInt('UPLOAD_DISK_RESERVE_BYTES', 1024 * 1024 * 1024)
export const UPLOAD_MIN_FREE_BYTES = UPLOAD_DISK_RESERVE_BYTES + MAX_UPLOAD_BYTES

// Один экземпляр на процесс: reserve/release синхронны и атомарны для всех запросов
// этого процесса. Счётчик живёт только в памяти и намеренно не переживает рестарт.
export const uploadQuota = new RollingByteQuota(UPLOAD_QUOTA_BYTES, UPLOAD_QUOTA_WINDOW_MS)
const statfsAsync = promisify(statfs)

export async function ensureUploadDiskSpace(): Promise<boolean> {
  const stats = await statfsAsync(UPLOAD_DIR)
  return stats.bavail * stats.bsize >= UPLOAD_MIN_FREE_BYTES
}

// Безопасное расширение из исходного имени: только буквы/цифры, максимум 10 символов.
function safeExt(filename: string): string {
  const ext = extname(filename).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ext ? '.' + ext.slice(0, 10) : ''
}

class UploadQuotaExceededError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Upload byte quota exceeded')
  }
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

    // Проверяем диск до открытия destination. Ошибка statfs также закрывает загрузку:
    // продолжать запись без уверенности в свободном месте опаснее, чем вернуть 503.
    try {
      if (!(await ensureUploadDiskSpace())) {
        return reply.code(503).send({
          error: 'На сервере недостаточно свободного места для загрузки',
          code: 'insufficient_disk_space'
        })
      }
    } catch (error) {
      request.log.warn({ err: error }, 'upload disk space check failed')
      return reply.code(503).send({
        error: 'Проверка свободного места на сервере недоступна',
        code: 'disk_space_check_unavailable'
      })
    }

    const data = await request.file()
    if (!data) return reply.code(400).send({ error: 'Файл не получен' })

    const filename = randomBytes(16).toString('hex') + safeExt(data.filename)
    const dest = join(UPLOAD_DIR, filename)
    const reservations: QuotaAllowed[] = []
    const releaseReservations = () => {
      for (const reservation of reservations) reservation.release()
    }

    // Квоту резервируем по мере чтения chunks, до их записи. Файл целиком в память не
    // попадает; при любом сбое резервы освобождаются, а частичный файл удаляется.
    const quotaStream = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        const reservation = uploadQuota.reserve(user.userId, chunk.length)
        if (!reservation.ok) {
          callback(new UploadQuotaExceededError(reservation.retryAfterMs))
          return
        }
        reservations.push(reservation)
        callback(null, chunk)
      }
    })

    try {
      await pipeline(data.file, quotaStream, createWriteStream(dest))

      // Превышен лимит размера — @fastify/multipart обрезает поток и ставит truncated.
      if (data.file.truncated) {
        releaseReservations()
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
    } catch (error) {
      releaseReservations()
      await unlink(dest).catch(() => {})

      if (error instanceof UploadQuotaExceededError) {
        const retryAfterSec = Math.max(1, Math.ceil(error.retryAfterMs / 1000))
        return reply.code(429).header('Retry-After', String(retryAfterSec)).send({
          error: 'Лимит объёма загрузок исчерпан',
          code: 'upload_quota_exceeded',
          retryAfterSec
        })
      }
      if (data.file.truncated) {
        return reply.code(413).send({ error: `Файл слишком большой (максимум ${MAX_UPLOAD_MB} МБ)` })
      }
      return reply.code(500).send({ error: 'Не удалось сохранить файл' })
    }
  })
}

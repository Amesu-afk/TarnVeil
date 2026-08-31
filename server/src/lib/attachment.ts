// Безопасная нормализация вложения, пришедшего с клиента (личка, каналы, форум).
// url ОБЯЗАН указывать на наш /uploads/ и нести подпись загрузки ?u= (см. signUploadUrl):
// прикрепить можно только файл, который загрузил сам отправитель, — иначе, узнав чужой
// URL, можно было бы «отмыть» доступ к нему через собственное сообщение. В БД храним
// уже чистый путь без query.
import { verifyUploadProof } from './auth'
import { MAX_UPLOAD_BYTES } from '../routes/upload'

export interface Attachment {
  url: string
  name: string
  type: string
  size: number
}

// Ровно тот же потолок, что и у самой загрузки: своё число здесь уже разъезжалось с
// /upload — файл заливался целиком, а на отправке сообщения молча отваливался. Берём
// константу оттуда, чтобы поднять лимит можно было в одном месте (тест это стережёт).
const MAX_ATTACHMENT_SIZE = MAX_UPLOAD_BYTES

// Имя файла в том виде, как его генерирует upload.ts: 32 hex-символа + короткое расширение
const UPLOAD_FILENAME = /^[a-f0-9]{32}(\.[a-z0-9]{1,10})?$/

// Разбирает клиентский url «/uploads/<имя>[?u=<подпись>]» на составляющие.
export function parseUploadUrl(url: string): { filename: string; clean: string; proof: string | null } | null {
  if (!url.startsWith('/uploads/')) return null
  const queryStart = url.indexOf('?')
  const clean = queryStart === -1 ? url : url.slice(0, queryStart)
  const filename = clean.slice('/uploads/'.length)
  if (!UPLOAD_FILENAME.test(filename)) return null
  const proof = queryStart === -1 ? null : new URLSearchParams(url.slice(queryStart + 1)).get('u')
  return { filename, clean, proof }
}

// Принять url аватарки/баннера из тела запроса. Разрешаем: текущее сохранённое значение
// (форма настроек присылает поле, даже если его не трогали) или новый url со свежей
// подписью загрузки. Возвращает чистый путь для БД или null, если url не годится.
export function acceptUploadUrl(url: string, userId: string, current: string | null): string | null {
  const parsed = parseUploadUrl(url)
  if (!parsed) return null
  if (parsed.clean === current) return parsed.clean
  if (parsed.proof && verifyUploadProof(parsed.filename, parsed.proof, userId)) return parsed.clean
  return null
}

export function sanitizeAttachment(a: unknown, uploaderId: string): Attachment | null {
  if (!a || typeof a !== 'object') return null
  const { url, name, type, size } = a as Record<string, unknown>
  if (typeof url !== 'string') return null
  const parsed = parseUploadUrl(url)
  if (!parsed || !parsed.proof || !verifyUploadProof(parsed.filename, parsed.proof, uploaderId)) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size > MAX_ATTACHMENT_SIZE) return null
  return {
    url: parsed.clean,
    name: typeof name === 'string' ? name.slice(0, 255) : 'файл',
    type: typeof type === 'string' ? type.slice(0, 100) : 'application/octet-stream',
    size
  }
}

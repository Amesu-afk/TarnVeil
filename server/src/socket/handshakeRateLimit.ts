// Рукопожатие Socket.IO — это JWT-проверка и 1–2 запроса к БД (пользователь и
// сессия устройства). Без лимита один IP может прокручивать неудачные попытки
// бесконечно: каждая стоит криптографии и похода в базу, даже когда токена нет.
// Считаем ДО verifyToken и БД: ведро на IP, burst на переподключения и запас
// на пачку вкладок, дальше — равномерное пополнение.
const BURST = 20
const PER_SECOND = 1
const MAX_BUCKETS = 5000

interface Bucket {
  tokens: number
  updatedAt: number
}

const buckets = new Map<string, Bucket>()

export interface HandshakeAllowance {
  allowed: boolean
  retryAfterMs: number
}

function forget(now: number): void {
  if (buckets.size <= MAX_BUCKETS) return
  const idleSince = now - (BURST / PER_SECOND) * 1000
  for (const [key, bucket] of buckets) {
    if (bucket.updatedAt <= idleSince) buckets.delete(key)
  }
}

export function takeHandshakeToken(ip: string, now: number = Date.now()): HandshakeAllowance {
  forget(now)
  const bucket = buckets.get(ip)
  if (!bucket) {
    buckets.set(ip, { tokens: BURST - 1, updatedAt: now })
    return { allowed: true, retryAfterMs: 0 }
  }
  bucket.tokens = Math.min(BURST, bucket.tokens + ((now - bucket.updatedAt) / 1000) * PER_SECOND)
  bucket.updatedAt = now
  if (bucket.tokens < 1) {
    return { allowed: false, retryAfterMs: Math.ceil(((1 - bucket.tokens) / PER_SECOND) * 1000) }
  }
  bucket.tokens -= 1
  return { allowed: true, retryAfterMs: 0 }
}

export function resetHandshakeLimits(): void {
  buckets.clear()
}

export const HANDSHAKE_LIMIT = { BURST, PER_SECOND }

// Лимит на события реального времени, которые ПИШУТ: создают строку в БД и веером
// расходятся по получателям, а сообщения ещё и уводят по пушу на каждого участника.
//
// Общий анти-флуд в index.ts (50 событий в секунду) от этого не спасает по двум
// причинам. Он считает НА СОКЕТ — а сокетов один аккаунт открывает сколько угодно,
// и потолок умножается на их число. И 50 записей в секунду — это не защита от
// записи, это защита от совсем уж бессмысленного шторма: пятьдесят сообщений в
// секунду в группе из девяти человек дают под четыреста пушей.
//
// Здесь ведро токенов на ПОЛЬЗОВАТЕЛЯ: разом можно выпустить накопленный запас
// (человек вставляет подряд несколько сообщений — это нормально), дальше темп
// ограничен пополнением. Живой человек в этот потолок не упирается: он рассчитан
// на «быстро печатаю и жму ввод», а не на цикл в консоли.

const BURST = 20 // сколько записей подряд можно сделать, ни разу не подождав
const PER_SECOND = 5 // с какой скоростью запас восстанавливается

interface Bucket {
  tokens: number
  updatedAt: number
}

const buckets = new Map<string, Bucket>()
let lastForgetAt = 0
// Периодическая уборка даже при небольшом числе ведёр: раньше forget срабатывал
// только после 1000 записей, и 999 пользователей, написавших по разу, висели в
// памяти до следующего всплеска.
const FORGET_INTERVAL_MS = 60_000

export interface WriteAllowance {
  allowed: boolean
  /** Через сколько появится следующий токен — уходит человеку в текст ошибки. */
  retryAfterMs: number
}

// Полное ведро ничего не помнит о своём владельце: держать его — значит копить по
// записи на каждого, кто когда-либо что-то написал. Прибираем на входе, чтобы не
// заводить ещё один таймер в процессе.
function forget(now: number): void {
  if (buckets.size < 1000 && now - lastForgetAt < FORGET_INTERVAL_MS) return
  lastForgetAt = now
  const idleSince = now - (BURST / PER_SECOND) * 1000
  for (const [key, bucket] of buckets) {
    if (bucket.updatedAt <= idleSince) buckets.delete(key)
  }
}

// Точечное забывание: аккаунт удалён/заблокирован — его ведро больше не нужно.
export function forgetWriteLimit(userId: string): void {
  buckets.delete(userId)
}

export function takeWriteToken(userId: string, now: number = Date.now()): WriteAllowance {
  forget(now)
  const bucket = buckets.get(userId)
  if (!bucket) {
    buckets.set(userId, { tokens: BURST - 1, updatedAt: now })
    return { allowed: true, retryAfterMs: 0 }
  }

  // Пополнение непрерывное, а не «раз в секунду пачкой»: иначе на границе окна
  // проходит двойная порция — ровно та дыра, из-за которой оконные счётчики
  // пропускают всплеск вдвое больше разрешённого.
  const refilled = ((now - bucket.updatedAt) / 1000) * PER_SECOND
  bucket.tokens = Math.min(BURST, bucket.tokens + refilled)
  bucket.updatedAt = now

  if (bucket.tokens < 1) {
    return { allowed: false, retryAfterMs: Math.ceil(((1 - bucket.tokens) / PER_SECOND) * 1000) }
  }
  bucket.tokens -= 1
  return { allowed: true, retryAfterMs: 0 }
}

// Только для тестов: состояние живёт в модуле, и без сброса тесты влияли бы друг на друга.
export function resetWriteLimits(): void {
  buckets.clear()
  lastForgetAt = 0
}

export const WRITE_LIMIT = { BURST, PER_SECOND }

// Лимит на события, которые не пишут в БД, но читают её на каждый вызов:
// `call_list` проходит по всем активным звонкам с проверкой прав, а
// `*_typing` — запросы блокировок/контактов. Общий анти-флуд (50 событий в
// секунду на сокет) от этого не спасает: он считается на сокет, а сокетов
// один аккаунт открывает сколько угодно.
//
// Ведро токенов на пользователя И на событие: typing не должен съедать запас
// call_list и наоборот. Параметры — с большим запасом над живым клиентом
// (typing шлётся не чаще раза в 2,5 с, список звонков — при открытии панели),
// но цикл в консоли в них упирается сразу.

const LIMITS: Record<string, { burst: number; perSecond: number }> = {
  call_list: { burst: 5, perSecond: 1 },
  dm_typing: { burst: 20, perSecond: 5 },
  group_dm_typing: { burst: 20, perSecond: 5 }
}

interface Bucket {
  tokens: number
  updatedAt: number
}

const buckets = new Map<string, Bucket>()
let lastForgetAt = 0
const FORGET_INTERVAL_MS = 60_000

// То же соображение, что в writeRateLimit: полное ведро ничего не помнит о
// владельце, а записи на каждого когда-либо зашедшего пользователя копятся.
function forget(now: number): void {
  if (buckets.size < 1000 && now - lastForgetAt < FORGET_INTERVAL_MS) return
  lastForgetAt = now
  for (const [key, bucket] of buckets) {
    if (bucket.updatedAt <= now - FORGET_INTERVAL_MS) buckets.delete(key)
  }
}

export function takeHeavyReadToken(event: string, userId: string, now: number = Date.now()): boolean {
  const limit = LIMITS[event]
  if (!limit) return true
  forget(now)
  const key = `${event}:${userId}`
  const bucket = buckets.get(key)
  if (!bucket) {
    buckets.set(key, { tokens: limit.burst - 1, updatedAt: now })
    return true
  }
  bucket.tokens = Math.min(limit.burst, bucket.tokens + ((now - bucket.updatedAt) / 1000) * limit.perSecond)
  bucket.updatedAt = now
  if (bucket.tokens < 1) return false
  bucket.tokens -= 1
  return true
}

// Только для тестов: состояние живёт в модуле, и без сброса тесты влияли бы друг на друга.
export function resetHeavyReadLimits(): void {
  buckets.clear()
  lastForgetAt = 0
}

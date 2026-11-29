export interface QuotaAllowed {
  ok: true
  remainingBytes: number
  retryAfterMs: 0
  release: () => void
}

export interface QuotaExceeded {
  ok: false
  remainingBytes: number
  retryAfterMs: number
}

export type QuotaReservation = QuotaAllowed | QuotaExceeded

interface QuotaEntry {
  id: number
  at: number
  bytes: number
}

interface UserQuota {
  usedBytes: number
  nextId: number
  entries: QuotaEntry[]
}

// Процессный rolling-квотный учёт. Методы синхронные: проверка остатка и добавление
// reservation происходят без await, поэтому параллельные загрузки одного процесса
// не могут одновременно израсходовать один и тот же остаток. Для нескольких процессов
// нужен общий внешний счётчик; здесь намеренно нет скрытой распределённой магии.
export class RollingByteQuota {
  private readonly users = new Map<string, UserQuota>()
  private reservationsSinceSweep = 0

  // Не держим состояния пользователей, которые больше не загружают файлы. Полный
  // проход делаем редко и амортизированно, а не на каждом chunk тяжёлого upload.
  private static readonly SWEEP_EVERY = 1024

  constructor(
    private readonly maxBytes: number,
    private readonly windowMs: number
  ) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new Error('maxBytes must be a positive safe integer')
    }
    if (!Number.isSafeInteger(windowMs) || windowMs <= 0) {
      throw new Error('windowMs must be a positive safe integer')
    }
  }

  reserve(userId: string, bytes: number, now = Date.now()): QuotaReservation {
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
      throw new Error('bytes must be a non-negative safe integer')
    }
    if (!Number.isFinite(now)) throw new Error('now must be finite')

    let quota = this.users.get(userId)
    if (quota) this.prune(quota, now)
    if (++this.reservationsSinceSweep >= RollingByteQuota.SWEEP_EVERY) {
      this.pruneAll(now)
      quota = this.users.get(userId)
      this.reservationsSinceSweep = 0
    }

    const usedBytes = quota?.usedBytes ?? 0
    const remainingBytes = this.maxBytes - usedBytes
    if (bytes > remainingBytes) {
      const first = quota?.entries[0]
      return {
        ok: false,
        remainingBytes,
        retryAfterMs: first ? Math.max(1, first.at + this.windowMs - now) : this.windowMs
      }
    }

    // Нулевые chunks не создаём: они не расходуют квоту и не должны заполнять очередь.
    if (bytes === 0) {
      return {
        ok: true,
        remainingBytes,
        retryAfterMs: 0,
        release: () => {}
      }
    }

    const state = quota ?? { usedBytes: 0, nextId: 0, entries: [] }
    if (!quota) this.users.set(userId, state)
    const id = ++state.nextId
    state.entries.push({ id, at: now, bytes })
    state.usedBytes += bytes

    return {
      ok: true,
      remainingBytes: this.maxBytes - state.usedBytes,
      retryAfterMs: 0,
      release: () => this.releaseEntry(userId, state, id)
    }
  }

  usage(userId: string, now = Date.now()): { usedBytes: number; remainingBytes: number; retryAfterMs: number } {
    const quota = this.users.get(userId)
    if (!quota) return { usedBytes: 0, remainingBytes: this.maxBytes, retryAfterMs: 0 }

    this.prune(quota, now)
    if (quota.entries.length === 0) {
      this.users.delete(userId)
      return { usedBytes: 0, remainingBytes: this.maxBytes, retryAfterMs: 0 }
    }

    return {
      usedBytes: quota.usedBytes,
      remainingBytes: this.maxBytes - quota.usedBytes,
      retryAfterMs: Math.max(1, quota.entries[0].at + this.windowMs - now)
    }
  }

  private pruneAll(now: number): void {
    for (const [userId, quota] of this.users) {
      this.prune(quota, now)
      if (quota.entries.length === 0) this.users.delete(userId)
    }
  }

  private prune(quota: UserQuota, now: number): void {
    const cutoff = now - this.windowMs
    let expired = 0
    while (expired < quota.entries.length && quota.entries[expired].at <= cutoff) {
      quota.usedBytes -= quota.entries[expired].bytes
      expired++
    }
    if (expired > 0) quota.entries.splice(0, expired)
  }

  private releaseEntry(userId: string, quota: UserQuota, id: number): void {
    const index = quota.entries.findIndex((entry) => entry.id === id)
    if (index === -1) return // release идемпотентен; запись могла уже истечь по времени

    quota.usedBytes -= quota.entries[index].bytes
    quota.entries.splice(index, 1)
    if (quota.entries.length === 0 && this.users.get(userId) === quota) this.users.delete(userId)
  }
}

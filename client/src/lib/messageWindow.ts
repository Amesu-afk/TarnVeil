// Окно отрисованной истории. В состоянии остаются все загруженные сообщения,
// но в DOM живёт только срез [start, start + size). Это ограничивает число строк
// и работу React на длинной переписке, не меняя прокрутку и поиск.
export const HISTORY_WINDOW = 200
export const HISTORY_WINDOW_STEP = 100

export function maxWindowStart(length: number, size = HISTORY_WINDOW): number {
  return Math.max(0, length - size)
}

export function normalizeWindowStart(start: number, length: number, size = HISTORY_WINDOW): number {
  if (!Number.isFinite(start)) return 0
  return Math.max(0, Math.min(Math.trunc(start), maxWindowStart(length, size)))
}

// Старт окна, в котором целевое сообщение окажется примерно по центру.
export function windowStartForIndex(index: number, length: number, size = HISTORY_WINDOW): number {
  if (index < 0 || length <= 0) return 0
  return normalizeWindowStart(index - Math.floor(size / 2), length, size)
}

export function windowBounds(start: number, length: number, size = HISTORY_WINDOW) {
  const safeStart = normalizeWindowStart(start, length, size)
  return { start: safeStart, end: Math.min(length, safeStart + size) }
}

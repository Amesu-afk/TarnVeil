import type { FastifyRequest } from 'fastify'
import { prisma } from './prisma'

// Сессия = один вход с одного устройства. Её id уходит в JWT (claim sid), поэтому
// «Выйти на этом устройстве» = удалить строку: конкретный токен сразу перестаёт
// проходить requireActiveUser, а остальные устройства продолжают работать.

// Токен живёт 7 дней; сессии старше этого срока уже ничего не подтверждают.
const SESSION_TTL_MS = 8 * 24 * 60 * 60 * 1000
// Пишем lastSeenAt не чаще раза в 5 минут: иначе каждый запрос приложения был бы UPDATE.
const TOUCH_INTERVAL_MS = 5 * 60 * 1000

export async function createSession(request: FastifyRequest, userId: string): Promise<string> {
  const session = await prisma.session.create({
    data: {
      userId,
      userAgent: (request.headers['user-agent'] ?? '').slice(0, 300) || null,
      ip: request.ip || null
    },
    select: { id: true }
  })
  return session.id
}

// Вызывается из requireActiveUser на каждом запросе — отсюда и троттлинг, и «не ждём».
export function touchSession(sessionId: string, lastSeenAt: Date): void {
  if (Date.now() - lastSeenAt.getTime() < TOUCH_INTERVAL_MS) return
  prisma.session.update({ where: { id: sessionId }, data: { lastSeenAt: new Date() } }).catch(() => {})
}

// Человекочитаемое «что это за устройство» из User-Agent. Своя мини-эвристика вместо
// зависимости на ua-parser: нам нужны ровно наши четыре клиента и обычный браузер.
export function describeDevice(userAgent: string | null | undefined): string {
  const ua = userAgent ?? ''
  if (!ua) return 'Неизвестное устройство'
  if (/Electron/i.test(ua)) return 'Приложение для Windows (Electron)'
  // Оболочка Tauri на Windows — это WebView2, отдельного маркера у неё нет; отличаем
  // по связке Edg + WebView2-ного Chrome без признаков обычного Edge-браузера.
  if (/Tauri/i.test(ua) || /WebView2/i.test(ua)) return 'Приложение для Windows (Tauri)'
  if (/Android/i.test(ua)) return /\bwv\b|Version\/\d/i.test(ua) ? 'Приложение для Android' : 'Браузер на Android'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'Браузер на iOS'

  const browser = /Firefox\//i.test(ua)
    ? 'Firefox'
    : /Edg\//i.test(ua)
      ? 'Edge'
      : /OPR\//i.test(ua)
        ? 'Opera'
        : /Chrome\//i.test(ua)
          ? 'Chrome'
          : /Safari\//i.test(ua)
            ? 'Safari'
            : 'Браузер'
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS X/i.test(ua)
      ? 'macOS'
      : /Linux/i.test(ua)
        ? 'Linux'
        : null
  return os ? `${browser} на ${os}` : browser
}

// Фоновая уборка: сессии, чей токен всё равно уже протух, только копятся в таблице.
export function startSessionSweep(): void {
  const sweep = setInterval(
    () => {
      prisma.session
        .deleteMany({ where: { lastSeenAt: { lt: new Date(Date.now() - SESSION_TTL_MS) } } })
        .catch(() => {})
    },
    6 * 60 * 60 * 1000
  )
  sweep.unref()
}

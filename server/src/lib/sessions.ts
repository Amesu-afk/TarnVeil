import type { FastifyRequest } from 'fastify'
import { prisma } from './prisma'
import { disconnectSessionSockets, emitToUser } from './realtime'
import { sendPushToUser } from './push'
import { TOKEN_TTL_DAYS } from './auth'

// Сессия = один вход с одного устройства. Её id уходит в JWT (claim sid), поэтому
// «Выйти на этом устройстве» = удалить строку: конкретный токен сразу перестаёт
// проходить requireActiveUser, а остальные устройства продолжают работать.

// Токен живёт TOKEN_TTL_DAYS с последнего продления, а продлевается он только при
// заходе в приложение, который заодно трогает lastSeenAt. Сессия, молчащая дольше срока
// токена (плюс сутки запаса на троттлинг lastSeenAt), уже ничего не подтверждает.
const SESSION_TTL_MS = (TOKEN_TTL_DAYS + 1) * 24 * 60 * 60 * 1000
// Пишем lastSeenAt не чаще раза в 5 минут: иначе каждый запрос приложения был бы UPDATE.
const TOUCH_INTERVAL_MS = 5 * 60 * 1000

// Потолок устройств на аккаунт: украденный пароль не должен давать неограниченное
// число живых сессий, а таблица не должна расти бесконечно. Самые старые сессии
// вытесняются при новом входе и сразу отключаются от сокетов.
const MAX_SESSIONS_PER_USER = 10

export async function createSession(request: FastifyRequest, userId: string): Promise<string> {
  const session = await prisma.session.create({
    data: {
      userId,
      userAgent: (request.headers['user-agent'] ?? '').slice(0, 300) || null,
      ip: request.ip || null
    },
    select: { id: true }
  })
  const stale = await prisma.session.findMany({
    where: { userId },
    orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
    skip: MAX_SESSIONS_PER_USER,
    select: { id: true }
  })
  if (stale.length > 0) {
    await prisma.session.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } })
    for (const s of stale) disconnectSessionSockets(s.id)
  }
  return session.id
}

// Вход по паролю — единственный момент, когда чужой человек может оказаться в аккаунте
// незаметно: ключи E2EE при этом не меняются, код безопасности у собеседника остаётся
// прежним, и «замок зелёный» ничего не подскажет. Поэтому пишем след и шумим.
//
// Push шлём, только если у аккаунта есть ДРУГИЕ живые сессии: если вход первый и
// единственный, предупреждать некого — это сам пользователь, и push прилетел бы ему
// в ту же секунду на то же устройство. Запись в колокольчике остаётся в любом случае.
export async function reportNewLogin(request: FastifyRequest, userId: string, sessionId: string): Promise<void> {
  try {
    const device = describeDevice(request.headers['user-agent'])
    const [alert, otherSessions] = await Promise.all([
      prisma.securityAlert.create({
        data: { userId, kind: 'new_login', device, ip: request.ip || null }
      }),
      prisma.session.count({ where: { userId, id: { not: sessionId } } })
    ])

    emitToUser(userId, 'security_alert', alert)
    if (otherSessions > 0) {
      await sendPushToUser(
        userId,
        {
          title: 'Вход в аккаунт',
          body: `${device}${alert.ip ? ` · ${alert.ip}` : ''}. Это не вы? Смените пароль и завершите сеанс в настройках.`,
          data: { type: 'security' }
        },
        'security'
      )
    }
  } catch {
    /* оповещение не должно ломать сам вход */
  }
}

// Восстановление доступа по коду. Шумим ГРОМЧЕ, чем при обычном входе, и push шлём
// всегда, без оглядки на другие живые сессии: код восстановления — единственный секрет,
// которым можно забрать аккаунт целиком, не зная пароля. Если им воспользовался чужой,
// у настоящего хозяина остаётся ровно это уведомление и запись в колокольчике.
export async function reportPasswordRecovered(request: FastifyRequest, userId: string): Promise<void> {
  try {
    const device = describeDevice(request.headers['user-agent'])
    const alert = await prisma.securityAlert.create({
      data: { userId, kind: 'password_recovered', device, ip: request.ip || null }
    })
    emitToUser(userId, 'security_alert', alert)
    await sendPushToUser(
      userId,
      {
        title: 'Пароль изменён по коду восстановления',
        body: `${device}${alert.ip ? ` · ${alert.ip}` : ''}. Это не вы? Немедленно смените пароль — прежние сеансы уже завершены.`,
        data: { type: 'security' }
      },
      'security'
    )
  } catch {
    /* оповещение не должно ломать само восстановление */
  }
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

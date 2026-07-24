import type { Server } from 'socket.io'
import { prisma } from '../lib/prisma'
import { setPresenceStatsProvider } from '../lib/realtime'
import type { SocketContext } from './context'

type OnlineEntry = { username: string; displayName: string; statusText: string | null; count: number }
type PresenceUser = Omit<OnlineEntry, 'count'>

// Подключённые сокеты пользователя. Само соединение ещё не означает «в сети»:
// Android WebView и скрытая браузерная вкладка могут долго держать сокет в фоне.
const online = new Map<string, OnlineEntry>()

// Сколько «активных» (foreground) сокетов у пользователя. Клиент шлёт app_state при
// сворачивании/разворачивании (visibilitychange). Пуш получателю шлём, когда активных нет —
// иначе свёрнутый Android-WebView ещё висит в online (сокет не отвалился по таймауту), сервер
// считал бы юзера онлайн и пуш бы не ушёл, а замороженная вкладка сообщение не показывает.
const foreground = new Map<string, number>()
const PRESENCE_OFFLINE_GRACE_MS = 25_000
const presenceOfflineTimers = new Map<string, { timer: NodeJS.Timeout; user: PresenceUser }>()

export function hasForeground(userId: string): boolean {
  return (foreground.get(userId) || 0) > 0
}

// Есть ли у пользователя хоть одно живое соединение (включая свёрнутое приложение).
// Звонки смотрят сюда, чтобы не доставлять отложенный вызов от уже ушедшего инициатора.
export function isConnected(userId: string): boolean {
  return online.has(userId)
}

function addForeground(userId: string): void {
  foreground.set(userId, (foreground.get(userId) || 0) + 1)
}

function removeForeground(userId: string): void {
  const n = Math.max(0, (foreground.get(userId) || 0) - 1)
  if (n === 0) foreground.delete(userId)
  else foreground.set(userId, n)
}

function presenceUser(entry: OnlineEntry): PresenceUser {
  return {
    username: entry.username,
    displayName: entry.displayName,
    statusText: entry.statusText
  }
}

export function presenceList() {
  const result = new Map<string, PresenceUser>()
  for (const [id, entry] of online) {
    if (hasForeground(id)) result.set(id, presenceUser(entry))
  }
  // Короткий grace-период не даёт статусу мигать при переключении приложения,
  // смене сети или быстрой перезагрузке страницы. Сокет уже может закрыться,
  // поэтому данные пользователя храним вместе с таймером отдельно от online.
  for (const [id, pending] of presenceOfflineTimers) {
    if (!result.has(id)) result.set(id, pending.user)
  }
  return Array.from(result.entries()).map(([id, user]) => ({ id, ...user }))
}

function cancelPresenceOffline(userId: string): boolean {
  const pending = presenceOfflineTimers.get(userId)
  if (!pending) return false
  clearTimeout(pending.timer)
  presenceOfflineTimers.delete(userId)
  return true
}

function touchLastSeen(userId: string, at = new Date()) {
  // updateMany с условием сохраняет время монотонным: параллельные disconnect/connect
  // с разных устройств не смогут поздним ответом откатить lastSeenAt назад.
  prisma.user.updateMany({
    where: { id: userId, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: at } }] },
    data: { lastSeenAt: at }
  }).catch(() => {})
}

function schedulePresenceOffline(io: Server, userId: string, user: PresenceUser) {
  if (hasForeground(userId) || presenceOfflineTimers.has(userId)) return
  const timer = setTimeout(() => {
    const pending = presenceOfflineTimers.get(userId)
    if (!pending || pending.timer !== timer) return
    presenceOfflineTimers.delete(userId)
    if (hasForeground(userId)) return

    const lastSeenAt = new Date()
    touchLastSeen(userId, lastSeenAt)
    // Отдельное событие сохраняет обратную совместимость: старые клиенты продолжат
    // читать массив presence, новые сразу получат точное серверное время выхода.
    io.emit('presence_last_seen', { id: userId, lastSeenAt: lastSeenAt.toISOString() })
    io.emit('presence', presenceList())
  }, PRESENCE_OFFLINE_GRACE_MS)
  timer.unref()
  presenceOfflineTimers.set(userId, { timer, user })
}

// Счётчики онлайна для админ-дашборда (/admin/system) + поддержание lastSeenAt.
export function startPresenceReporting(io: Server) {
  setPresenceStatsProvider(() => ({
    foreground: foreground.size,
    connected: online.size,
    sockets: io.of('/').sockets.size
  }))

  // Долгоживущие сессии (десктоп неделями держит один сокет, app_state не меняется) не должны
  // выпадать из «активны за сутки» дашборда: раз в 15 минут отмечаем lastSeenAt всем, у кого
  // приложение сейчас открыто. Условие lt сохраняет монотонность (как в touchLastSeen).
  const lastSeenHeartbeat = setInterval(() => {
    const ids = [...foreground.keys()]
    if (ids.length === 0) return
    const at = new Date()
    prisma.user.updateMany({
      where: { id: { in: ids }, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: at } }] },
      data: { lastSeenAt: at }
    }).catch(() => {})
  }, 15 * 60_000)
  lastSeenHeartbeat.unref()
}

export function enterPresence({ io, socket, user, displayName }: SocketContext) {
  // Новое активное устройство отменяет отложенный переход в офлайн.
  cancelPresenceOffline(user.userId)
  const entry = online.get(user.userId)
  if (entry) entry.count++
  else
    online.set(user.userId, {
      username: user.username,
      displayName,
      statusText: (socket.data.statusText as string | null) ?? null,
      count: 1
    })
  // Новый сокет считаем активным (foreground); клиент уточнит через app_state, если свёрнут.
  socket.data.foreground = true
  addForeground(user.userId)
  // Даже если процесс аварийно перезапустится и disconnect не успеет записаться,
  // в БД останется хотя бы время последнего успешного активного подключения.
  touchLastSeen(user.userId)
  io.emit('presence', presenceList())
}

export function leavePresence({ io, socket, user }: SocketContext) {
  const wasPresent = hasForeground(user.userId) || presenceOfflineTimers.has(user.userId)
  const entryBeforeDisconnect = online.get(user.userId)
  const userForPresence = entryBeforeDisconnect ? presenceUser(entryBeforeDisconnect) : null
  if (socket.data.foreground) removeForeground(user.userId)
  const e = online.get(user.userId)
  if (e) {
    e.count--
    if (e.count <= 0) online.delete(user.userId)
  }
  // Если пользователь уже был признан офлайн (фоновый сокет отключился после
  // истечения grace), не возвращаем его ошибочно в online ещё на 25 секунд.
  if (wasPresent && !hasForeground(user.userId) && userForPresence) {
    schedulePresenceOffline(io, user.userId, userForPresence)
  }
  io.emit('presence', presenceList())
}

// onResume вызывается, когда приложение вернулось из фона: звонки досылают туда
// вызов, пришедший push-ом, пока приложение было свёрнуто. Через параметр, а не
// импортом из calls.ts — иначе presence и calls импортировали бы друг друга.
export function registerPresenceHandlers(ctx: SocketContext, { onResume }: { onResume: () => void }) {
  const { io, socket, user, on } = ctx

  // Мобильный клиент сообщает, свёрнуто ли приложение (visibilitychange). Это нужно,
  // чтобы звонок, пришедший через push, появился в UI после возврата в приложение.
  on('app_state', ({ foreground: fg }: { foreground?: boolean }) => {
    const next = fg !== false
    if (socket.data.foreground === next) return
    const wasPresent = hasForeground(user.userId) || presenceOfflineTimers.has(user.userId)
    socket.data.foreground = next
    if (next) {
      cancelPresenceOffline(user.userId)
      addForeground(user.userId)
      touchLastSeen(user.userId)
      onResume()
      if (!wasPresent) io.emit('presence', presenceList())
    } else {
      removeForeground(user.userId)
      const current = online.get(user.userId)
      if (current && !hasForeground(user.userId)) schedulePresenceOffline(io, user.userId, presenceUser(current))
    }
  })

  // Кастомный статус: сохраняем в БД + обновляем presence живьём для всех
  on('set_status', async (
    payload: { text?: string } | undefined,
    ack?: (result: { ok: boolean; error?: string; statusText?: string | null }) => void
  ) => {
    const status = (payload?.text || '').trim().slice(0, 80) || null
    try {
      await prisma.user.update({ where: { id: user.userId }, data: { statusText: status } })
      socket.data.statusText = status
      const e = online.get(user.userId)
      if (e) e.statusText = status
      io.emit('presence', presenceList())
      ack?.({ ok: true, statusText: status })
    } catch {
      ack?.({ ok: false, error: 'Не удалось сохранить статус' })
    }
  })
}

import type { Server, Socket } from 'socket.io'
import { prisma } from '../lib/prisma'
import { setPresenceStatsProvider } from '../lib/realtime'
import { isBlocked } from '../lib/blocks'
import type { SocketContext } from './context'

// Кто может видеть presence: сам пользователь, его друзья и участники общих
// сообществ. Данные для этого приходят из рукопожатия (serverIds, friendIds,
// blockedIds) и хранятся вместе с онлайном, чтобы каждая дельта не ходила в БД.
type PresenceMeta = { serverIds: string[]; friendIds: string[]; blockedIds: string[] }
type PresenceUser = { username: string; displayName: string; statusText: string | null }
type OnlineEntry = PresenceUser & PresenceMeta & { count: number }
type PendingPresence = PresenceUser & PresenceMeta
type PresenceEntry = { id: string } & PresenceUser & PresenceMeta

// Подключённые сокеты пользователя. Пока хотя бы одно соединение живо, пользователь
// остаётся «в сети» на всех клиентах. Видимость приложения учитывается отдельно —
// она нужна для push-уведомлений, но не должна заставлять статус мигать.
const online = new Map<string, OnlineEntry>()

// Сколько «активных» (foreground) сокетов у пользователя. Клиент шлёт app_state при
// сворачивании/разворачивании (visibilitychange). Пуш получателю шлём, когда активных нет —
// иначе свёрнутый Android-WebView ещё висит в online (сокет не отвалился по таймауту), сервер
// считал бы юзера онлайн и пуш бы не ушёл, а замороженная вкладка сообщение не показывает.
const foreground = new Map<string, number>()
const PRESENCE_OFFLINE_GRACE_MS = 25_000
const presenceOfflineTimers = new Map<string, { timer: NodeJS.Timeout; user: PendingPresence }>()

// io нужен не только обработчикам сокетов, но и REST-роуту блокировки: она меняет
// видимость в уже открытых соединениях. Сохраняем его при старте.
let presenceIO: Server | null = null

// «Меня не видят те, с кем блокировка»: для каждой пары оба сокета входят в комнату
// hide:<другой>. Рассылка presence идёт в .except(hide:<кого рассылаем>), поэтому
// блокировка симметрична и в сети, а не только в интерфейсе.
const hideRoom = (id: string) => `hide:${id}`

export function hasForeground(userId: string): boolean {
  return (foreground.get(userId) || 0) > 0
}

// Есть ли у пользователя хоть одно живое соединение (включая свёрнутое приложение).
// Звонки смотрят сюда, чтобы не доставлять отложенный вызов от уже ушедшего инициатора.
export function isConnected(userId: string): boolean {
  return online.has(userId)
}

// Отвалился ли пользователь только что: офлайн-грейс присутствия ещё тикает.
// Звонкам это нужно, чтобы отличить мигание связи от настоящего ухода: в первом
// случае приглашение стоит подержать и дослать при переподключении.
export function recentlyDisconnected(userId: string): boolean {
  return presenceOfflineTimers.has(userId)
}

function addForeground(userId: string): void {
  foreground.set(userId, (foreground.get(userId) || 0) + 1)
}

function removeForeground(userId: string): void {
  const n = Math.max(0, (foreground.get(userId) || 0) - 1)
  if (n === 0) foreground.delete(userId)
  else foreground.set(userId, n)
}

function publicPresence(entry: PresenceUser): PresenceUser {
  return { username: entry.username, displayName: entry.displayName, statusText: entry.statusText }
}

function metaOf(entry: PresenceMeta): PresenceMeta {
  return { serverIds: entry.serverIds, friendIds: entry.friendIds, blockedIds: entry.blockedIds }
}

function socketMeta(socket: Socket): PresenceMeta {
  return {
    serverIds: (socket.data.serverIds as string[] | undefined) ?? [],
    friendIds: (socket.data.friendIds as string[] | undefined) ?? [],
    blockedIds: (socket.data.blockedIds as string[] | undefined) ?? []
  }
}

// Онлайн вместе с коротким grace-периодом (он не даёт статусу мигать при переключении
// приложения, смене сети или быстрой перезагрузке страницы).
function presenceEntries(): PresenceEntry[] {
  const result = new Map<string, PresenceUser & PresenceMeta>()
  for (const [id, entry] of online) result.set(id, { ...publicPresence(entry), ...metaOf(entry) })
  for (const [id, pending] of presenceOfflineTimers) {
    if (!result.has(id)) result.set(id, pending.user)
  }
  return Array.from(result, ([id, entry]) => ({ id, ...entry }))
}

// Правило видимости presence. Вынесено чистой функцией, чтобы покрыть тестом:
// себя видно всегда, остальных — только если нет блокировки (в любую сторону)
// и есть дружба или общее сообщество.
export function canSeePresence(
  viewer: { id: string } & PresenceMeta,
  target: { id: string } & PresenceMeta
): boolean {
  if (viewer.id === target.id) return true
  if (viewer.blockedIds.includes(target.id)) return false
  if (viewer.friendIds.includes(target.id)) return true
  return target.serverIds.some((serverId) => viewer.serverIds.includes(serverId))
}

function visiblePresenceFor(viewerId: string, viewer: PresenceMeta) {
  return presenceEntries()
    .filter((entry) => canSeePresence({ id: viewerId, ...viewer }, entry))
    .map((entry) => ({ id: entry.id, ...publicPresence(entry) }))
}

// Куда доставлять событие о пользователе: его собственные устройства, друзья и
// комнаты всех его сообществ. Socket.IO схлопывает пересечения комнат сам.
function presenceRooms(userId: string, meta: PresenceMeta): string[] {
  return [
    `user:${userId}`,
    ...meta.serverIds.map((id) => `server:${id}`),
    ...meta.friendIds.map((id) => `user:${id}`)
  ]
}

function emitPresenceEvent(io: Server, userId: string, meta: PresenceMeta, event: string, payload: unknown): void {
  io.to(presenceRooms(userId, meta)).except(hideRoom(userId)).emit(event, payload)
}

// Совместимость со старыми сборками: они знают только полный presence. Список
// считается персонально для каждого зрителя (онлайн-карта обычно небольшая), поэтому
// приватность не зависит от версии клиента. При росте онлайна это место стоит
// заменить согласованием возможностей клиента и перестать слать снимки тем, кто
// понимает presence_delta.
function emitScopedSnapshot(io: Server): void {
  for (const [viewerId, entry] of online) {
    io.to(`user:${viewerId}`).emit('presence', visiblePresenceFor(viewerId, entry))
  }
}

let snapshotTimer: NodeJS.Timeout | null = null
let lastSnapshotAt = 0
const SNAPSHOT_MIN_INTERVAL_MS = 30_000

function scheduleSnapshot(io: Server) {
  if (snapshotTimer) return
  const wait = Math.max(0, SNAPSHOT_MIN_INTERVAL_MS - (Date.now() - lastSnapshotAt))
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null
    lastSnapshotAt = Date.now()
    emitScopedSnapshot(io)
  }, wait)
  snapshotTimer.unref()
}

function emitPresenceDelta(io: Server, userId: string, meta: PresenceMeta, delta: {
  added?: Array<{ id: string } & PresenceUser>
  removed?: string[]
  updated?: Array<{ id: string } & PresenceUser>
}) {
  emitPresenceEvent(io, userId, meta, 'presence_delta', delta)
  // Совместимость со старыми сборками: они знают только полный presence,
  // поэтому он всё равно уходит, но не чаще раза в 30 секунд.
  scheduleSnapshot(io)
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

// Точное время выхода доступно только админ-панели и БД: в рассылке округляем
// до пяти минут, чтобы presence не работал точным трекером чужого распорядка.
const COARSE_LAST_SEEN_MS = 5 * 60 * 1000
function coarseLastSeen(at: Date): string {
  return new Date(Math.floor(at.getTime() / COARSE_LAST_SEEN_MS) * COARSE_LAST_SEEN_MS).toISOString()
}

function schedulePresenceOffline(io: Server, userId: string, user: PendingPresence) {
  if (isConnected(userId) || presenceOfflineTimers.has(userId)) return
  const timer = setTimeout(() => {
    const pending = presenceOfflineTimers.get(userId)
    if (!pending || pending.timer !== timer) return
    presenceOfflineTimers.delete(userId)
    if (isConnected(userId)) return

    const lastSeenAt = new Date()
    touchLastSeen(userId, lastSeenAt)
    // Отдельное событие сохраняет обратную совместимость: старые клиенты продолжат
    // читать массив presence, новые сразу получат серверное время выхода.
    emitPresenceEvent(io, userId, pending.user, 'presence_last_seen', { id: userId, lastSeenAt: coarseLastSeen(lastSeenAt) })
    emitPresenceDelta(io, userId, pending.user, { removed: [userId] })
  }, PRESENCE_OFFLINE_GRACE_MS)
  timer.unref()
  presenceOfflineTimers.set(userId, { timer, user })
}

// Счётчики онлайна для админ-дашборда (/admin/system) + поддержание lastSeenAt.
export function startPresenceReporting(io: Server) {
  presenceIO = io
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

function socketsOf(io: Server, room: string): Socket[] {
  const ids = io.sockets.adapter.rooms.get(room)
  if (!ids) return []
  const sockets: Socket[] = []
  for (const id of ids) {
    const socket = io.sockets.sockets.get(id)
    if (socket) sockets.push(socket)
  }
  return sockets
}

// Блокировка/разблокировка применилась: обновляем hide-комнаты и сразу присылаем
// обоим свежий отфильтрованный список, чтобы чужая карточка исчезла из presence
// не после перезагрузки, а тут же.
export async function refreshPresenceBlocks(a: string, b: string): Promise<void> {
  const io = presenceIO
  if (!io) return
  const blocked = await isBlocked(a, b)
  for (const [viewerId, otherId] of [[a, b], [b, a]] as const) {
    for (const socket of socketsOf(io, `user:${viewerId}`)) {
      if (blocked) socket.join(hideRoom(otherId))
      else socket.leave(hideRoom(otherId))
    }
  }
  for (const id of [a, b]) {
    const entry = online.get(id)
    if (entry) io.to(`user:${id}`).emit('presence', visiblePresenceFor(id, entry))
  }
}

export function enterPresence({ io, socket, user, displayName }: SocketContext) {
  // Новое активное устройство отменяет отложенный переход в офлайн.
  cancelPresenceOffline(user.userId)
  const meta = socketMeta(socket)
  // Блокировки, существовавшие до подключения, должны действовать и на этом сокете.
  for (const id of meta.blockedIds) socket.join(hideRoom(id))

  const entry = online.get(user.userId)
  const wasOnline = !!entry
  if (entry) entry.count++
  else
    online.set(user.userId, {
      username: user.username,
      displayName,
      statusText: (socket.data.statusText as string | null) ?? null,
      count: 1,
      ...meta
    })
  // Новый сокет считаем активным (foreground); клиент уточнит через app_state, если свёрнут.
  socket.data.foreground = true
  addForeground(user.userId)
  // Даже если процесс аварийно перезапустится и disconnect не успеет записаться,
  // в БД останется хотя бы время последнего успешного активного подключения.
  touchLastSeen(user.userId)
  // Новому сокету сразу нужен полный список, остальным — только факт появления.
  socket.emit('presence', visiblePresenceFor(user.userId, meta))
  if (!wasOnline) {
    const current = online.get(user.userId)
    if (current) emitPresenceDelta(io, user.userId, meta, { added: [{ id: user.userId, ...publicPresence(current) }] })
  }
}

export function leavePresence({ io, socket, user }: SocketContext) {
  const wasPresent = isConnected(user.userId) || presenceOfflineTimers.has(user.userId)
  const entryBeforeDisconnect = online.get(user.userId)
  const meta = entryBeforeDisconnect ? metaOf(entryBeforeDisconnect) : socketMeta(socket)
  const userForPresence: PendingPresence | null = entryBeforeDisconnect
    ? { ...publicPresence(entryBeforeDisconnect), ...meta }
    : null
  if (socket.data.foreground) removeForeground(user.userId)
  const e = online.get(user.userId)
  if (e) {
    e.count--
    if (e.count <= 0) online.delete(user.userId)
  }
  // Если пользователь уже был признан офлайн (фоновый сокет отключился после
  // истечения grace), не возвращаем его ошибочно в online ещё на 25 секунд.
  if (wasPresent && !isConnected(user.userId) && userForPresence) {
    schedulePresenceOffline(io, user.userId, userForPresence)
  }
  // Пока идёт grace-период, пользователь продолжает числиться онлайн — дельту
  // removed отправит таймер. Полный снимок нужен только старым клиентам.
  scheduleSnapshot(io)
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
    socket.data.foreground = next
    if (next) {
      addForeground(user.userId)
      touchLastSeen(user.userId)
      onResume()
    } else {
      removeForeground(user.userId)
    }
  })

  // Кастомный статус: сохраняем в БД + обновляем presence живьём для тех, кто может его видеть.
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
      const current = online.get(user.userId)
      if (current) {
        emitPresenceDelta(io, user.userId, metaOf(current), { updated: [{ id: user.userId, ...publicPresence(current) }] })
      }
      ack?.({ ok: true, statusText: status })
    } catch {
      ack?.({ ok: false, error: 'Не удалось сохранить статус' })
    }
  })
}

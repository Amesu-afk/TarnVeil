import type { Server } from 'socket.io'
import { grantMediaPresence, hasMediaPresence, revokeMediaPresence } from '../lib/mediaPresence'
import { removeUserFromMediaRoom } from '../lib/mediaAdmin'
import { authorizeChannelAccess, type ChannelAccessUser } from '../lib/channelAccess'
import { isUserMuted } from '../lib/perms'
import { prisma } from '../lib/prisma'
import { broadcastVoiceState, removeFromVoice, spatialList, spatialRooms, voiceRooms, type SpatialMember } from './mediaRooms'
import type { SocketContext } from './context'

// Транспортный разрыв сокета — не уход из комнаты. Ping timeout, переключение
// Wi-Fi→LTE и засыпание ноутбука рвут Socket.IO, но путь к SFU живёт отдельным
// соединением со своими пингами и в этот момент чаще всего ещё работает.
//
// Раньше любой такой обрыв снимал участника с голосового канала и выселял его из
// комнаты SFU, а вернуться было уже нельзя: /media/session требует присутствия, а
// клиент повторно voice_join не отправлял. Личные звонки так не ломаются —
// у них есть CALL_RECONNECT_GRACE_MS (см. calls.ts). Теперь то же правило
// действует и для голосовых каналов, и для пространственных комнат.
//
// Окно шире пятнадцати секунд: клиент повторяет попытки по нарастающей паузе
// (RECONNECT_DELAYS_MS в useVoice.ts, около полутора минут суммарно). При этом
// присутствие восстанавливает и повторный voice_join после возврата сокета,
// поэтому держать «призрак» в канале дольше полуминуты смысла нет: если
// соединение не вернулось за это время, человека честнее убрать из списка.
export const VOICE_RECONNECT_GRACE_MS = 30_000

// Окно для space-комнат можно укоротить в тестах: 30 секунд ожидания в
// интеграционном тесте не нужны.
function spatialGraceMs(): number {
  const value = Number(process.env.SPATIAL_RECONNECT_GRACE_MS)
  return Number.isFinite(value) && value > 0 ? value : 30_000
}

interface PendingVoiceReconnect {
  io: Server
  socketId: string
  channelId: string
  userId: string
  username: string
  displayName: string
  token: string | undefined
  sid: string | undefined
  sessionVersion: number
  timer: NodeJS.Timeout
}

const pendingVoiceReconnects = new Map<string, PendingVoiceReconnect>()

interface PendingSpatialReconnect {
  io: Server
  room: string
  socketId: string
  userId: string
  member: SpatialMember
  token: string | undefined
  sid: string | undefined
  sessionVersion: number
  timer: NodeJS.Timeout
}

// Пространственные комнаты держат участника по socketId и координатам. При
// транспортном обрыве переносим запись на новый сокет, а не выбрасываем человека
// из комнаты: иначе смена Wi-Fi→LTE выкидывает из spatial мгновенно, хотя голос
// переживает то же самое 30 секунд.
const pendingSpatialReconnects = new Map<string, PendingSpatialReconnect>()

export function holdSpatialForReconnect(ctx: SocketContext, reason: string): boolean {
  if (!isVoiceTransportFlap(reason)) return false
  let held = false
  for (const [room, members] of spatialRooms) {
    const member = members.get(ctx.socket.id)
    if (!member) continue
    held = true
    const key = `${room}:${ctx.socket.id}`
    if (pendingSpatialReconnects.has(key)) continue
    const timer = setTimeout(() => expireSpatialReconnect(key), spatialGraceMs())
    timer.unref?.()
    pendingSpatialReconnects.set(key, {
      io: ctx.io,
      room,
      socketId: ctx.socket.id,
      userId: ctx.user.userId,
      member: { ...member },
      token: typeof ctx.socket.handshake.auth?.token === 'string' ? ctx.socket.handshake.auth.token : undefined,
      sid: ctx.user.sid,
      sessionVersion: ctx.user.sessionVersion ?? 0,
      timer,
    })
  }
  return held
}

function expireSpatialReconnect(key: string): void {
  const pending = pendingSpatialReconnects.get(key)
  if (!pending) return
  pendingSpatialReconnects.delete(key)
  const members = spatialRooms.get(pending.room)
  if (!members?.has(pending.socketId)) return
  members.delete(pending.socketId)
  revokeMediaPresence(pending.room, pending.userId, pending.socketId)
  if (!hasMediaPresence(pending.room, pending.userId)) {
    void removeUserFromMediaRoom(pending.room, pending.userId, pending.member.username)
  }
  pending.io.to(`spatialroom:${pending.room}`).emit('spatial_left', { userId: pending.userId })
  if (members.size === 0) spatialRooms.delete(pending.room)
  console.info(JSON.stringify({
    event: 'spatial_transport_recovery_expired',
    userId: pending.userId,
    socketId: pending.socketId,
    room: pending.room,
  }))
}

export async function resumeSpatialAfterReconnect(ctx: SocketContext): Promise<void> {
  for (const pending of Array.from(pendingSpatialReconnects.values())) {
    if (pending.io !== ctx.io || pending.userId !== ctx.user.userId) continue
    if (pending.socketId === ctx.socket.id) continue
    if (!sameSession(pending, ctx)) continue
    const members = spatialRooms.get(pending.room)
    if (!members?.has(pending.socketId)) continue
    // Как и в resumeVoiceAfterReconnect: прямая сверка членства и мута из БД
    // внутри grace-окна; отказ — pending долежит до expireSpatialReconnect.
    if (!(await canResumeSpatial(ctx.user, pending.room))) {
      console.info(JSON.stringify({
        event: 'spatial_transport_recovery_refused',
        userId: pending.userId,
        socketId: ctx.socket.id,
        room: pending.room,
      }))
      continue
    }
    clearTimeout(pending.timer)
    pendingSpatialReconnects.delete(`${pending.room}:${pending.socketId}`)
    members.delete(pending.socketId)
    members.set(ctx.socket.id, { ...pending.member, userId: pending.userId })
    revokeMediaPresence(pending.room, pending.userId, pending.socketId)
    grantMediaPresence(pending.room, pending.userId, ctx.socket.id)
    ctx.socket.data.spatialRoom = pending.room
    void ctx.socket.join(`spatialroom:${pending.room}`)
    ctx.io.to(`spatialroom:${pending.room}`).emit('spatial_state', { room: pending.room, peers: spatialList(pending.room) })
    console.info(JSON.stringify({
      event: 'spatial_transport_recovered',
      userId: pending.userId,
      oldSocketId: pending.socketId,
      socketId: ctx.socket.id,
      room: pending.room,
    }))
  }
}

// Те же причины, что и у звонков: это обрыв транспорта, а не осознанный выход и
// не выброс сервером (бан, смена пароля, удаление канала).
export function isVoiceTransportFlap(reason: string): boolean {
  return reason === 'ping timeout' || reason === 'transport close' || reason === 'transport error'
}

function findVoiceChannel(socketId: string): string | undefined {
  for (const [channelId, members] of voiceRooms) {
    if (members.has(socketId)) return channelId
  }
  return undefined
}

/**
 * Удержать членство в голосовой комнате на время восстановления транспорта.
 * Возвращает true, если удерживать было что, — тогда вызывающий не должен убирать
 * сокет обычным путём (removeFromVoice снимет его по истечении окна).
 */
export function holdVoiceForReconnect(ctx: SocketContext, reason: string): boolean {
  if (!isVoiceTransportFlap(reason)) return false
  if (pendingVoiceReconnects.has(ctx.socket.id)) return true
  const channelId = findVoiceChannel(ctx.socket.id)
  if (!channelId) return false
  const member = voiceRooms.get(channelId)?.get(ctx.socket.id)
  if (!member) return false

  const timer = setTimeout(() => expireVoiceReconnect(ctx.socket.id), VOICE_RECONNECT_GRACE_MS)
  timer.unref?.()
  pendingVoiceReconnects.set(ctx.socket.id, {
    io: ctx.io,
    socketId: ctx.socket.id,
    channelId,
    userId: member.userId,
    username: member.username,
    displayName: member.displayName,
    token: ctx.socket.handshake.auth?.token,
    sid: ctx.user.sid,
    sessionVersion: ctx.user.sessionVersion ?? 0,
    timer,
  })
  console.info(JSON.stringify({
    event: 'voice_transport_interrupted',
    userId: ctx.user.userId,
    socketId: ctx.socket.id,
    channelId,
    reason,
    graceMs: VOICE_RECONNECT_GRACE_MS,
  }))
  return true
}

function expireVoiceReconnect(socketId: string): void {
  const pending = pendingVoiceReconnects.get(socketId)
  if (!pending) return
  pendingVoiceReconnects.delete(socketId)
  // Новый сокет мог уже забрать членство — тогда это пустая операция. Иначе
  // штатное удаление: снять присутствие и выселить из комнаты SFU.
  if (removeFromVoice(socketId)) broadcastVoiceState(pending.io)
  console.info(JSON.stringify({
    event: 'voice_transport_recovery_expired',
    userId: pending.userId,
    socketId,
    channelId: pending.channelId,
  }))
}

// Сервер сам рвёт соединение на бане, смене пароля и завершении сессии на другом
// устройстве. Наследство такой сессии не принадлежит, поэтому token/sid/
// sessionVersion сверяются так же, как в resumeCallsAfterReconnect.
function sameSession(
  pending: { token?: string; sid?: string; sessionVersion: number },
  ctx: SocketContext
): boolean {
  if (pending.sessionVersion !== (ctx.user.sessionVersion ?? 0)) return false
  // sid — стабильный идентификатор устройства и не меняется при продлении JWT.
  if (pending.sid && ctx.user.sid) return pending.sid === ctx.user.sid
  if (pending.sid || ctx.user.sid) return false
  const token = ctx.socket.handshake.auth?.token
  return typeof pending.token === 'string' && pending.token.length > 0 && pending.token === token
}

// Перечитывание прав из БД в момент resume (L4, аудит 2026-11-29): между hold и
// resume проходит до 30 секунд, и внутри может закрыться кик/бан/мут. Кик и бан
// АКТИВНО вычищают voiceRooms/пpисутствие (resume ниже упрётся в members?.has),
// но это была косвенная гарантия: забудет будущая дорожка отзова — и наследство
// вернётся молча. Здесь сверка прямая и fail-closed: отказ или сбой БД = не
// восстанавливаем (pending долежит до обычной expire-очистки).
async function canResumeVoice(user: ChannelAccessUser, channelId: string): Promise<boolean> {
  try {
    const access = await authorizeChannelAccess(channelId, user)
    if (!access.ok) return false
    return !(await isUserMuted(user.userId, access.serverId)).muted
  } catch {
    return false
  }
}

async function canResumeSpatial(user: ChannelAccessUser, room: string): Promise<boolean> {
  const serverId = room.startsWith('spatial:') ? room.slice('spatial:'.length) : ''
  if (!serverId) return false
  try {
    if (!user.isGlobalAdmin) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId } },
        select: { id: true }
      })
      if (!member) return false
    }
    return !(await isUserMuted(user.userId, serverId)).muted
  } catch {
    return false
  }
}

/**
 * Новый сокет той же сессии забирает членство у оборванного. Вызывается до
 * регистрации обработчиков, поэтому voice_join от клиента приходит уже к
 * состоявшемуся участнику — там проверка has(socket.id) делает повторный вход
 * идемпотентным и просто подтверждает присутствие.
 */
export async function resumeVoiceAfterReconnect(ctx: SocketContext): Promise<void> {
  for (const pending of Array.from(pendingVoiceReconnects.values())) {
    if (pending.io !== ctx.io || pending.userId !== ctx.user.userId) continue
    if (pending.socketId === ctx.socket.id) continue
    if (!sameSession(pending, ctx)) continue
    const members = voiceRooms.get(pending.channelId)
    if (!members?.has(pending.socketId)) continue
    // Права перечитываем ДО восстановления: кик/бан/мут внутри grace-окна
    // не должны вернуть наследство (см. canResumeVoice). Отказ оставляет
    // pending на обычной expire-очистке.
    if (!(await canResumeVoice(ctx.user, pending.channelId))) {
      console.info(JSON.stringify({
        event: 'voice_transport_recovery_refused',
        userId: pending.userId,
        socketId: ctx.socket.id,
        channelId: pending.channelId,
      }))
      continue
    }
    clearTimeout(pending.timer)
    pendingVoiceReconnects.delete(pending.socketId)
    members.delete(pending.socketId)
    members.set(ctx.socket.id, {
      userId: pending.userId,
      username: pending.username,
      displayName: pending.displayName,
    })
    // Присутствие переезжает на новый сокет, поэтому /media/session продолжает
    // выдавать токен без паузы на повторный voice_join.
    revokeMediaPresence(pending.channelId, pending.userId, pending.socketId)
    grantMediaPresence(pending.channelId, pending.userId, ctx.socket.id)
    broadcastVoiceState(ctx.io)
    console.info(JSON.stringify({
      event: 'voice_transport_recovered',
      userId: pending.userId,
      oldSocketId: pending.socketId,
      socketId: ctx.socket.id,
      channelId: pending.channelId,
    }))
    return
  }
}

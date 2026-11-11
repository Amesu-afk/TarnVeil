import type { Server } from 'socket.io'
import { grantMediaPresence, revokeMediaPresence } from '../lib/mediaPresence'
import { broadcastVoiceState, removeFromVoice, voiceRooms } from './mediaRooms'
import type { SocketContext } from './context'

// Транспортный разрыв сокета — не уход из комнаты. Ping timeout, переключение
// Wi-Fi→LTE и засыпание ноутбука рвут Socket.IO, но путь к SFU живёт отдельным
// соединением со своими пингами и в этот момент чаще всего ещё работает.
//
// Раньше любой такой обрыв снимал участника с голосового канала и выселял его из
// комнаты SFU, а вернуться было уже нельзя: /media/session требует присутствия, а
// клиент повторно voice_join не отправлял. Личные звонки так не ломаются —
// у них есть CALL_RECONNECT_GRACE_MS (см. calls.ts). Теперь то же правило
// действует и для голосовых каналов. Пространственные комнаты (spatial_*) пока
// остаются на прежнем поведении: они снимаются в removeFromSpatial без окна.
//
// Окно шире пятнадцати секунд: клиент повторяет попытки по нарастающей паузе
// (RECONNECT_DELAYS_MS в useVoice.ts, около полутора минут суммарно). При этом
// присутствие восстанавливает и повторный voice_join после возврата сокета,
// поэтому держать «призрак» в канале дольше полуминуты смысла нет: если
// соединение не вернулось за это время, человека честнее убрать из списка.
export const VOICE_RECONNECT_GRACE_MS = 30_000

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
function sameSession(pending: PendingVoiceReconnect, ctx: SocketContext): boolean {
  if (pending.sessionVersion !== (ctx.user.sessionVersion ?? 0)) return false
  if (pending.sid && ctx.user.sid) return pending.sid === ctx.user.sid
  const token = ctx.socket.handshake.auth?.token
  return typeof pending.token === 'string' && pending.token.length > 0 && pending.token === token
}

/**
 * Новый сокет той же сессии забирает членство у оборванного. Вызывается до
 * регистрации обработчиков, поэтому voice_join от клиента приходит уже к
 * состоявшемуся участнику — там проверка has(socket.id) делает повторный вход
 * идемпотентным и просто подтверждает присутствие.
 */
export function resumeVoiceAfterReconnect(ctx: SocketContext): void {
  for (const pending of Array.from(pendingVoiceReconnects.values())) {
    if (pending.io !== ctx.io || pending.userId !== ctx.user.userId) continue
    if (pending.socketId === ctx.socket.id) continue
    if (!sameSession(pending, ctx)) continue
    const members = voiceRooms.get(pending.channelId)
    if (!members?.has(pending.socketId)) continue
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

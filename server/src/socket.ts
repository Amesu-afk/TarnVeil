import type { Server } from 'socket.io'
import type { Prisma } from '@prisma/client'
import { prisma } from './lib/prisma'
import { verifyToken, isAdmin, type TokenPayload } from './lib/auth'
import { canManageServer, isUserMuted, logAudit } from './lib/perms'
import { setIO, setRealtimeVoiceHandlers, setPresenceStatsProvider, emitToServer } from './lib/realtime'
import { sendPushToUser, pushEnabled } from './lib/push'
import {
  grantCallAccess,
  revokeCallAccess,
  revokeCallRoom
} from './lib/callGrants'
import { deleteMediaRoom, removeUserFromMediaRoom } from './lib/mediaAdmin'
import {
  grantMediaPresence,
  hasMediaPresence,
  revokeMediaPresence,
} from './lib/mediaPresence'
import { decryptDM, encryptDM } from './lib/dmCrypto'
import { banActive } from './lib/ban'
import { resolveRoleMentionTargets } from './lib/roleMentions'
import { sanitizeAttachment, type Attachment } from './lib/attachment'
import {
  groupDmMessageInclude,
  groupDmMessageOutput,
  summarizeGroupDmReactions
} from './lib/groupDmMessage'

// Роль глобального администратора всегда берётся из БД в socket middleware, а не
// из JWT. Это не позволяет старому или поддельному claim влиять на доступ.
interface SocketUser extends TokenPayload {
  isGlobalAdmin: boolean
}

interface SendMessagePayload {
  channelId: string
  content: string
  attachment?: Attachment
}

interface DmSendPayload {
  clientId?: string
  replyToId?: string
  recipientId?: string
  content?: string
  attachment?: Attachment
}

interface GroupDmSendPayload {
  clientId?: string
  replyToId?: string
  groupId?: string
  content?: string
  attachment?: Attachment
}

type DmSendAck = (result: { ok: true; message: Record<string, unknown> } | { ok: false; error: string }) => void
type GroupDmSendAck = (result: { ok: true; message: Record<string, unknown> } | { ok: false; error: string }) => void
type DmReactionAck = (
  result:
    | { ok: true; messageId: string; reactions: { emoji: string; count: number; mine: boolean }[] }
    | { ok: false; error: string }
) => void

const DM_REACTION_EMOJIS = new Set(['👍', '❤️', '😂', '😮', '😢', '🔥'])

function summarizeDmReactions(rows: { emoji: string; userId: string }[], viewerId: string) {
  const grouped = new Map<string, { emoji: string; count: number; mine: boolean }>()
  for (const row of rows) {
    const current = grouped.get(row.emoji)
    if (current) {
      current.count += 1
      if (row.userId === viewerId) current.mine = true
    } else {
      grouped.set(row.emoji, { emoji: row.emoji, count: 1, mine: row.userId === viewerId })
    }
  }
  return Array.from(grouped.values())
}

const dmMessageInclude = {
  sender: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } },
  recipient: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } },
  replyTo: {
    select: {
      id: true,
      content: true,
      senderId: true,
      attachmentUrl: true,
      attachmentName: true,
      attachmentType: true,
      editedAt: true,
      deletedAt: true,
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
    }
  }
} as const

type DmMessageWithRelations = Prisma.DirectMessageGetPayload<{ include: typeof dmMessageInclude }>

function dmMessageOutput(message: DmMessageWithRelations) {
  const deliveredContent = message.deletedAt
    ? ''
    : message.content.startsWith('e2e:')
      ? message.content
      : decryptDM(message.content)
  const deliveredReply = message.replyTo
    ? {
        ...message.replyTo,
        content: message.replyTo.deletedAt
          ? ''
          : message.replyTo.content.startsWith('e2e:')
            ? message.replyTo.content
            : decryptDM(message.replyTo.content)
      }
    : null
  return {
    id: message.id,
    clientId: message.clientId,
    replyToId: message.replyToId,
    replyTo: deliveredReply,
    content: deliveredContent,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    deletedAt: message.deletedAt,
    senderId: message.senderId,
    recipientId: message.recipientId,
    pinned: message.pinned,
    attachmentUrl: message.attachmentUrl,
    attachmentName: message.attachmentName,
    attachmentType: message.attachmentType,
    attachmentSize: message.attachmentSize,
    sender: message.sender,
    recipient: message.recipient
  }
}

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
function hasForeground(userId: string): boolean {
  return (foreground.get(userId) || 0) > 0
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

// Кто в каких голосовых каналах: channelId -> Map<socketId, {userId, username, displayName}>
const voiceRooms = new Map<string, Map<string, { userId: string; username: string; displayName: string }>>()

interface CallState {
  room: string
  participants: Set<string> // userId
  sockets: Set<string>      // socketId
  invites: Map<string, string> // invitee userId -> inviter userId
  inviteTimers: Map<string, NodeJS.Timeout>
}
const activeCalls = new Map<string, CallState>()

// Пространственные аудио-комнаты: room("spatial:<serverId>") -> Map<socketId, участник+координаты>.
// Координаты нормированы [0..1] (не зависят от размера холста). Звук участников клиент глушит
// по расстоянию сам (через локальное управление громкостью) — сервер лишь синхронизирует позиции.
interface SpatialMember {
  userId: string
  username: string
  name: string
  avatarUrl: string | null
  x: number
  y: number
}
const spatialRooms = new Map<string, Map<string, SpatialMember>>()
function clamp01(n: unknown): number {
  const x = typeof n === 'number' && Number.isFinite(n) ? n : 0.5
  return x < 0 ? 0 : x > 1 ? 1 : x
}

// Ожидающие звонки для тех, кто был офлайн в момент вызова (приложение закрыто).
// Шлём push и держим звонок, пока вызываемый не откроет приложение (доставим incoming_call
// при подключении) или не выйдет таймаут. calleeId -> данные звонка.
interface CallFrom {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
}
const pendingCalls = new Map<string, { from: CallFrom; room: string; timer: NodeJS.Timeout }>()
const PENDING_CALL_TTL = 45000 // 45с — сколько ждём, пока вызываемый откроет приложение

function presenceList() {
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

// Состояние голосовых каналов: { channelId: [{socketId, userId, username, displayName}] }
// Приватная рассылка: пользователь видит участников голосовых каналов только тех серверов,
// членом которых он является (или если он админ).
async function sendVoiceStateToSocket(socket: any) {
  const sUser = socket.data.user
  if (!sUser) return
  try {
    const activeChannelIds = Array.from(voiceRooms.keys())
    const channels = await prisma.channel.findMany({
      where: { id: { in: activeChannelIds } },
      select: { id: true, serverId: true }
    })
    const channelToServerMap = new Map(channels.map(c => [c.id, c.serverId]))

    const memberships = await prisma.membership.findMany({
      where: { userId: sUser.userId },
      select: { serverId: true }
    })
    const myServerIds = new Set(memberships.map(m => m.serverId))
    const isUserAdmin = isAdmin(sUser)

    const obj: Record<string, { socketId: string; userId: string; username: string; displayName: string }[]> = {}
    for (const [channelId, members] of voiceRooms) {
      const serverId = channelToServerMap.get(channelId)
      if (isUserAdmin || (serverId && myServerIds.has(serverId))) {
        obj[channelId] = Array.from(members.entries()).map(([socketId, v]) => ({
          socketId,
          userId: v.userId,
          username: v.username,
          displayName: v.displayName
        }))
      }
    }
    socket.emit('voice_state', obj)
  } catch (e) {
    console.error('Error in sendVoiceStateToSocket:', e)
  }
}

function broadcastVoiceState(io: Server) {
  for (const s of io.sockets.sockets.values()) {
    sendVoiceStateToSocket(s).catch(() => {})
  }
}

// Имя TarnMedia-комнаты для звонка пары (детерминированно — обе стороны вычисляют одинаково)
function dmRoom(a: string, b: string): string {
  return 'dmcall:' + [a, b].sort().join('_')
}

// Дружат ли двое (принятая заявка в любую сторону). Проверка прав для сокет-событий
// (личка, «печатает», звонки) — общаться/звонить можно только друзьям.
async function areFriends(a: string, b: string): Promise<boolean> {
  const fr = await prisma.friendship.findFirst({
    where: {
      status: 'accepted',
      OR: [
        { requesterId: a, addresseeId: b },
        { requesterId: b, addresseeId: a }
      ]
    },
    select: { id: true }
  })
  return !!fr
}

const SPAM_WINDOW_MS = 5000
const spamTracker = new Map<string, number[]>()

export function setupSocket(io: Server) {
  setIO(io) // дать REST-роутам возможность слать события через сокет (друзья/личка)

  // Подметаем анти-спам-счётчики: ключ «user:server» без свежих отметок больше не нужен,
  // иначе Map растёт весь аптайм по числу уникальных пар пользователь×сервер.
  const spamSweep = setInterval(() => {
    const now = Date.now()
    for (const [key, ticks] of spamTracker) {
      if (ticks.length === 0 || now - ticks[ticks.length - 1] >= SPAM_WINDOW_MS) spamTracker.delete(key)
    }
  }, 60_000)
  spamSweep.unref()

  // Счётчики онлайна для админ-дашборда (/admin/system).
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

  const cancelPresenceOffline = (userId: string): boolean => {
    const pending = presenceOfflineTimers.get(userId)
    if (!pending) return false
    clearTimeout(pending.timer)
    presenceOfflineTimers.delete(userId)
    return true
  }

  const touchLastSeen = (userId: string, at = new Date()) => {
    // updateMany с условием сохраняет время монотонным: параллельные disconnect/connect
    // с разных устройств не смогут поздним ответом откатить lastSeenAt назад.
    prisma.user.updateMany({
      where: { id: userId, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: at } }] },
      data: { lastSeenAt: at }
    }).catch(() => {})
  }

  const schedulePresenceOffline = (userId: string, user: PresenceUser) => {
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

  function clearCallInvite(call: CallState, inviteeId: string) {
    const timer = call.inviteTimers.get(inviteeId)
    if (timer) clearTimeout(timer)
    call.inviteTimers.delete(inviteeId)
    call.invites.delete(inviteeId)
    revokeCallAccess(call.room, inviteeId)

    const pending = pendingCalls.get(inviteeId)
    if (pending?.room === call.room) {
      clearTimeout(pending.timer)
      pendingCalls.delete(inviteeId)
    }
  }

  function closeCall(call: CallState, fromUserId: string, notify = true) {
    for (const timer of call.inviteTimers.values()) clearTimeout(timer)
    for (const inviteeId of call.invites.keys()) {
      const pending = pendingCalls.get(inviteeId)
      if (pending?.room === call.room) pendingCalls.delete(inviteeId)
    }
    call.inviteTimers.clear()
    call.invites.clear()

    if (notify) io.to(`call:${call.room}`).emit('call_ended', { from: fromUserId, room: call.room })
    for (const socketId of call.sockets) {
      io.sockets.sockets.get(socketId)?.leave(`call:${call.room}`)
    }
    activeCalls.delete(call.room)
    revokeCallRoom(call.room)
    void deleteMediaRoom(call.room)
  }

  function removeCallSocket(call: CallState, socketId: string, userId: string, username?: string): boolean {
    call.sockets.delete(socketId)
    const hasAnotherSocket = Array.from(call.sockets).some(
      (id) => io.sockets.sockets.get(id)?.data.user?.userId === userId
    )
    if (hasAnotherSocket) return false

    call.participants.delete(userId)
    revokeCallAccess(call.room, userId)
    void removeUserFromMediaRoom(call.room, userId, username)
    return true
  }

  function cancelInvitesFrom(call: CallState, inviterId: string) {
    for (const [inviteeId, senderId] of Array.from(call.invites.entries())) {
      if (senderId !== inviterId) continue
      io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
      clearCallInvite(call, inviteeId)
    }
  }

  function scheduleInviteTimeout(call: CallState, inviteeId: string, inviterId: string): NodeJS.Timeout {
    const previous = call.inviteTimers.get(inviteeId)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(() => {
      if (call.invites.get(inviteeId) !== inviterId) return
      clearCallInvite(call, inviteeId)
      io.to(`user:${inviterId}`).emit('call_unavailable', { toUserId: inviteeId, reason: 'timeout' })
      io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
      if (call.participants.size <= 1 && call.invites.size === 0) closeCall(call, inviterId, false)
    }, PENDING_CALL_TTL)
    call.inviteTimers.set(inviteeId, timer)
    return timer
  }

  // Убрать сокет из всех голосовых комнат + уведомить оставшихся (voice_peer_left)
  function removeFromVoice(socketId: string): boolean {
    let changed = false
    for (const [channelId, members] of voiceRooms) {
      const member = members.get(socketId)
      if (member && members.delete(socketId)) {
        revokeMediaPresence(channelId, member.userId, socketId)
        if (!hasMediaPresence(channelId, member.userId)) {
          void removeUserFromMediaRoom(channelId, member.userId, member.username)
        }
        changed = true
        if (members.size === 0) voiceRooms.delete(channelId)
      }
    }
    return changed
  }

  // Текущие участники пространственной комнаты (для синхронизации позиций новичку/всем).
  function spatialList(room: string): SpatialMember[] {
    const m = spatialRooms.get(room)
    return m ? Array.from(m.values()) : []
  }
  // Убрать сокет из всех пространственных комнат — вернуть список затронутых комнат (для рассылки).
  function removeFromSpatial(socketId: string): string[] {
    const rooms: string[] = []
    for (const [room, members] of spatialRooms) {
      const member = members.get(socketId)
      if (member && members.delete(socketId)) {
        revokeMediaPresence(room, member.userId, socketId)
        if (!hasMediaPresence(room, member.userId)) {
          void removeUserFromMediaRoom(room, member.userId, member.username)
        }
        rooms.push(room)
        if (members.size === 0) spatialRooms.delete(room)
      }
    }
    return rooms
  }

  // Убрать ВСЕ другие подключения пользователя (userId) из голосовых и пространственных комнат,
  // принудительно отключив их через сокет, чтобы не было конфликтов при переподключении с новой вкладки.
  function ejectUserFromVoiceAndSpatial(userId: string, currentSocketId: string): boolean {
    let changed = false
    // 1. Проверяем обычные голосовые комнаты
    for (const [channelId, members] of voiceRooms) {
      for (const [socketId, member] of members) {
        if (member.userId === userId && socketId !== currentSocketId) {
          members.delete(socketId)
          revokeMediaPresence(channelId, member.userId, socketId)
          if (!hasMediaPresence(channelId, member.userId)) {
            void removeUserFromMediaRoom(channelId, member.userId, member.username)
          }
          if (members.size === 0) voiceRooms.delete(channelId)
          io.to(socketId).emit('voice_force_leave', { channelId })
          changed = true
          const otherSocket = io.sockets.sockets.get(socketId)
          if (otherSocket) {
            otherSocket.leave(`channel:${channelId}`)
          }
        }
      }
    }

    // 2. Проверяем пространственные комнаты
    for (const [room, members] of spatialRooms) {
      for (const [socketId, member] of members) {
        if (member.userId === userId && socketId !== currentSocketId) {
          members.delete(socketId)
          revokeMediaPresence(room, member.userId, socketId)
          if (!hasMediaPresence(room, member.userId)) {
            void removeUserFromMediaRoom(room, member.userId, member.username)
          }
          if (members.size === 0) spatialRooms.delete(room)
          io.to(socketId).emit('spatial_force_leave', { room })
          io.to(`spatialroom:${room}`).emit('spatial_left', { userId })
          const otherSocket = io.sockets.sockets.get(socketId)
          if (otherSocket) {
            otherSocket.leave(`spatialroom:${room}`)
          }
        }
      }
    }
    return changed
  }

  function ejectUserFromServerVoice(userId: string, serverId: string, channelIds: string[]) {
    const allowedChannels = new Set(channelIds)
    let voiceChanged = false
    for (const [channelId, members] of voiceRooms) {
      if (!allowedChannels.has(channelId)) continue
      for (const [socketId, member] of members) {
        if (member.userId !== userId) continue
        members.delete(socketId)
        revokeMediaPresence(channelId, member.userId, socketId)
        io.to(socketId).emit('voice_force_leave', { channelId, reason: 'kicked' })
        voiceChanged = true
      }
      if (members.size === 0) voiceRooms.delete(channelId)
    }

    const spatialRoom = `spatial:${serverId}`
    const spatialMembers = spatialRooms.get(spatialRoom)
    if (spatialMembers) {
      for (const [socketId, member] of spatialMembers) {
        if (member.userId !== userId) continue
        spatialMembers.delete(socketId)
        revokeMediaPresence(spatialRoom, member.userId, socketId)
        const targetSocket = io.sockets.sockets.get(socketId)
        if (targetSocket) {
          targetSocket.data.spatialRoom = undefined
          targetSocket.leave(`spatialroom:${spatialRoom}`)
        }
        io.to(`spatialroom:${spatialRoom}`).emit('spatial_left', { userId })
      }
      if (spatialMembers.size === 0) spatialRooms.delete(spatialRoom)
    }
    if (voiceChanged) broadcastVoiceState(io)
  }

  function closeVoiceChannelState(channelId: string) {
    const members = voiceRooms.get(channelId)
    if (!members) return
    for (const [socketId, member] of members) {
      revokeMediaPresence(channelId, member.userId, socketId)
      io.to(socketId).emit('voice_force_leave', { channelId, reason: 'channel_deleted' })
    }
    voiceRooms.delete(channelId)
    broadcastVoiceState(io)
  }

  setRealtimeVoiceHandlers({
    ejectUser: ejectUserFromServerVoice,
    closeChannel: closeVoiceChannelState
  })

  // Аутентификация сокета: клиент передаёт JWT в handshake.auth.token.
  // Заодно достаём ник для отображения из БД (в токене его нет).
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined
    const user = token ? verifyToken(token) : null
    if (!user) return next(new Error('unauthorized'))
    const db = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { displayName: true, avatarUrl: true, statusText: true, isGlobalAdmin: true, bannedAt: true, bannedUntil: true, sessionVersion: true }
    })
    if (!db) return next(new Error('unauthorized'))
    // Бан проверяем раньше sessionVersion — бан тоже увеличивает версию (admin.ts),
    // иначе забаненный всегда получал бы неспецифичный unauthorized вместо banned.
    // Забаненный не подключается к реальному времени (чат/голос/звонки)
    if (banActive(db)) return next(new Error('banned'))
    // Токен отозван (бан уже отловлен выше; тут — смена пароля после выпуска токена)
    if ((user.sessionVersion ?? 0) !== db.sessionVersion) return next(new Error('unauthorized'))
    socket.data.user = { ...user, isGlobalAdmin: db.isGlobalAdmin } satisfies SocketUser
    socket.data.displayName = db?.displayName || user.username
    socket.data.avatarUrl = db?.avatarUrl ?? null
    socket.data.statusText = db?.statusText ?? null
    // JWT живёт 7 дней (auth.ts), а сокет иначе жил бы вечно и с протухшим токеном.
    // По истечении рвём соединение — клиент перепроверит сессию через /auth/me (lib/socket.ts)
    // и уйдёт на экран входа. Дальше ~24.8 дней setTimeout не умеет — такой таймер не ставим.
    const ttlMs = user.exp ? user.exp * 1000 - Date.now() : 0
    if (ttlMs > 0 && ttlMs <= 0x7fffffff) {
      const expiryTimer = setTimeout(() => socket.disconnect(true), ttlMs)
      socket.on('disconnect', () => clearTimeout(expiryTimer))
    }
    next()
  })

  io.on('connection', (socket) => {
    const user = socket.data.user as SocketUser
    const displayName = (socket.data.displayName as string) || user.username

    // Безопасная регистрация обработчиков:
    // 1) кривой payload (событие без данных → деструктуризация undefined) или ошибка в БД
    //    не должны ронять процесс — по умолчанию исключение в обработчике socket.io уходит
    //    в uncaughtException; ловим и синхронные ошибки, и отклонённые промисы;
    // 2) анти-флуд: не больше EV_LIMIT событий в секунду на сокет (кроме disconnect — его
    //    обработчик чистит presence/voice, терять его нельзя).
    const EV_LIMIT = 50
    let evCount = 0
    let evWindow = Date.now()
    const on = (event: string, handler: (...args: any[]) => unknown) => {
      socket.on(event, (...args: any[]) => {
        if (event !== 'disconnect') {
          const now = Date.now()
          if (now - evWindow >= 1000) {
            evWindow = now
            evCount = 0
          }
          if (++evCount > EV_LIMIT) return // тихо отбрасываем флуд
        }
        try {
          const r = handler(...args)
          if (r instanceof Promise) r.catch((e) => console.error(`socket "${event}":`, e))
        } catch (e) {
          console.error(`socket "${event}":`, e)
        }
      })
    }

    // Персональная комната — для личных событий (личка, заявки в друзья)
    socket.join(`user:${user.userId}`)
    // Комнаты серверов — для уведомлений о новых сообщениях в каналах (индикатор непрочитанного)
    prisma.membership
      .findMany({ where: { userId: user.userId }, select: { serverId: true } })
      .then((ms) => ms.forEach((m) => socket.join(`server:${m.serverId}`)))
      .catch(() => {})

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

    const deliverPendingCall = () => {
      const pending = pendingCalls.get(user.userId)
      if (!pending) return
      pendingCalls.delete(user.userId)
      const call = activeCalls.get(pending.room)
      if (call?.invites.get(user.userId) === pending.from.id && online.has(pending.from.id)) {
        socket.emit('incoming_call', { from: pending.from, room: pending.room })
      }
    }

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
        deliverPendingCall()
        if (!wasPresent) io.emit('presence', presenceList())
      } else {
        removeForeground(user.userId)
        const current = online.get(user.userId)
        if (current && !hasForeground(user.userId)) schedulePresenceOffline(user.userId, presenceUser(current))
      }
    })
    sendVoiceStateToSocket(socket).catch(() => {})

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

    console.log(`🔌 ${user.username} подключился (${socket.id})`)

    // Если на нас «висит» звонок (звонили push-ом, пока приложение было закрыто) —
    // доставляем входящий звонок сейчас, когда соединение установлено.
    deliverPendingCall()

    on('join_channel', async (channelId?: string) => {
      if (!channelId) return
      // Подписываемся на канал только если пользователь — участник его сервера (или админ),
      // иначе можно было бы получать new_message чужого сервера, зная id канала.
      const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } })
      if (!channel) return
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
        })
        if (!member) return
      }
      for (const room of socket.rooms) {
        if (room.startsWith('channel:')) socket.leave(room)
      }
      socket.join(`channel:${channelId}`)
    })

    on('send_message', async (payload: SendMessagePayload) => {
      const content = (payload?.content ?? '').trim()
      const channelId = payload?.channelId
      const attachment = sanitizeAttachment(payload?.attachment, user.userId)
      // Пустой текст допустим, если есть вложение
      if ((!content && !attachment) || !channelId || content.length > 2000) return

      const channel = await prisma.channel.findUnique({
        where: { id: channelId },
        include: { server: { select: { onboardingEnabled: true, ownerId: true } } }
      })
      if (!channel) return

      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member && !isAdmin(user)) return

      const isServerOwner = channel.server.ownerId === user.userId
      const isMod = isServerOwner || isAdmin(user) || (member && (member.role === 'admin' || member.role === 'moderator'))

      if (channel.isPrivate && !isMod) return
      if (channel.server.onboardingEnabled && member && !member.rulesAccepted && !isServerOwner && !isAdmin(user)) return

      const muteCheck = await isUserMuted(user.userId, channel.serverId)
      if (muteCheck.muted) return

      // Авто-модерация: Защита от спама (rate limit: не более 5 сообщений за 5 секунд)
      const spamKey = `${user.userId}:${channel.serverId}`
      const spamNow = Date.now()
      const userTicks = spamTracker.get(spamKey) || []
      const recentTicks = userTicks.filter(t => spamNow - t < SPAM_WINDOW_MS)
      recentTicks.push(spamNow)
      spamTracker.set(spamKey, recentTicks)

      if (recentTicks.length > 5) {
        // Участник спамит! Автоматически выдаём мут на 5 минут
        const durationMin = 5
        const expiresAt = new Date(spamNow + durationMin * 60 * 1000)
        
        await prisma.punishment.create({
          data: {
            serverId: channel.serverId,
            userId: user.userId,
            moderatorId: 'system', // Системный мут
            type: 'mute',
            reason: 'Авто-модерация: Спам сообщениями',
            expiresAt
          }
        })
        
        // Логируем в аудит
        await logAudit(
          channel.serverId,
          'system',
          'System',
          'mute',
          'user',
          user.userId,
          user.username,
          'Auto-Moderation: Spamming messages (5 min mute)'
        ).catch(() => {})

        // Сообщаем всем в комнате
        emitToServer(channel.serverId, 'member_punished', {
          serverId: channel.serverId,
          userId: user.userId,
          type: 'mute',
          expiresAt
        })

        // Отправляем системное сообщение об ошибке пользователю
        socket.emit('error', { message: 'Вы замучены на 5 минут за спам сообщениями.' })
        return
      }

      const message = await prisma.message.create({
        data: {
          content,
          channelId,
          authorId: user.userId,
          attachmentUrl: attachment?.url ?? null,
          attachmentName: attachment?.name ?? null,
          attachmentType: attachment?.type ?? null,
          attachmentSize: attachment?.size ?? null
        },
        include: { author: { select: { id: true, username: true, displayName: true, avatarUrl: true} } }
      })

      io.to(`channel:${channelId}`).emit('new_message', {
        id: message.id,
        content: message.content,
        channelId: message.channelId,
        createdAt: message.createdAt,
        attachmentUrl: message.attachmentUrl,
        attachmentName: message.attachmentName,
        attachmentType: message.attachmentType,
        attachmentSize: message.attachmentSize,
        author: message.author
      })
      // Лёгкое уведомление всем участникам сервера — для индикатора непрочитанного в других каналах
      io.to(`server:${channel.serverId}`).emit('channel_activity', {
        channelId,
        serverId: channel.serverId,
        authorId: user.userId
      })

      // Упоминания: парсим <@userId> из текста и шлём персональное уведомление каждому
      const mentionRe = /<@([a-zA-Z0-9_-]+)>/g
      const mentionedIds = new Set<string>()
      let mentionMatch: RegExpExecArray | null
      while ((mentionMatch = mentionRe.exec(content)) !== null) mentionedIds.add(mentionMatch[1])
      if (mentionedIds.size > 0) {
        const validMembers = await prisma.membership.findMany({
          where: { serverId: channel.serverId, userId: { in: [...mentionedIds] } },
          select: { userId: true }
        })
        for (const mem of validMembers) {
          if (mem.userId === user.userId) continue
          io.to(`user:${mem.userId}`).emit('mention', {
            messageId: message.id,
            channelId,
            serverId: channel.serverId,
            authorName: message.author.displayName || message.author.username,
            content: content.slice(0, 100)
          })
          // Push is device-specific: a foreground desktop session must not suppress
          // the notification on the user's Android devices.
          sendPushToUser(
            mem.userId,
            {
              title: `${message.author.displayName || message.author.username} упомянул вас`,
              body: content.slice(0, 100) || '📎 Вложение',
              data: { type: 'mention', serverId: channel.serverId, channelId }
            },
            'mention'
          ).catch(() => {})
        }
      }

      // Упоминания ролей: парсим <@&roleName> и уведомляем участников с этой ролью
      const roleRe = /<@&([a-zA-Z0-9_-]+)>/g
      const mentionedRoles = new Set<string>()
      let roleMatch: RegExpExecArray | null
      while ((roleMatch = roleRe.exec(content)) !== null) mentionedRoles.add(roleMatch[1])
      if (mentionedRoles.size > 0) {
        const notifyUserIds = await resolveRoleMentionTargets(channel.serverId, channel.server.ownerId, mentionedRoles)

        for (const targetUserId of notifyUserIds) {
          if (targetUserId === user.userId) continue
          // Избегаем повторного уведомления, если пользователь уже упомянут лично
          if (mentionedIds.has(targetUserId)) continue

          io.to(`user:${targetUserId}`).emit('mention', {
            messageId: message.id,
            channelId,
            serverId: channel.serverId,
            authorName: message.author.displayName || message.author.username,
            content: content.slice(0, 100)
          })

          sendPushToUser(
            targetUserId,
            {
              title: `${message.author.displayName || message.author.username} упомянул роль`,
              body: content.slice(0, 100) || '📎 Вложение',
              data: { type: 'mention', serverId: channel.serverId, channelId }
            },
            'mention'
          ).catch(() => {})
        }
      }
    })

    // Удалить сообщение: автор, либо тот, кто управляет сообществом (владелец/админ
    // сообщества или глобальный админ сервиса). Уведомляем всех в канале.
    on('delete_message', async (payload: { messageId?: string }) => {
      const messageId = payload?.messageId
      if (!messageId) return

      const message = await prisma.message.findUnique({
        where: { id: messageId },
        select: { channelId: true, authorId: true, channel: { select: { serverId: true } } }
      })
      if (!message) return
      if (message.authorId !== user.userId && !(await canManageServer(user, message.channel.serverId))) return

      await prisma.message.delete({ where: { id: messageId } })
      io.to(`channel:${message.channelId}`).emit('message_deleted', {
        id: messageId,
        channelId: message.channelId
      })
    })

    // Личное сообщение (текст или вложение). Только между друзьями. Эхо отправителю — как new_message в каналах.
    on('dm_send', async (payload: DmSendPayload, ack?: DmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const content = (payload?.content ?? '').trim()
        const recipientId = payload?.recipientId
        const attachment = sanitizeAttachment(payload?.attachment, user.userId)
        const clientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : ''
        const replyToId = typeof payload?.replyToId === 'string' ? payload.replyToId.trim() : ''
        if (clientId && !/^[A-Za-z0-9:_-]{8,80}$/.test(clientId)) return fail('Некорректный идентификатор сообщения')
        if (replyToId && !/^[A-Za-z0-9_-]{8,80}$/.test(replyToId)) return fail('Некорректная ссылка на сообщение')
      // E2E-сообщение: клиент уже зашифровал текст (префикс e2e:) — сервер видит только шифроблоб,
      // прочитать не может. Такой блоб длиннее открытого текста, поэтому лимит для него выше,
      // и серверный at-rest к нему НЕ применяем (хранить и слать как есть — клиент расшифрует).
      const isE2E = content.startsWith('e2e:')
      const maxLen = isE2E ? 8000 : 2000
      // Пустой текст допустим, если есть вложение
        if ((!content && !attachment) || !recipientId || content.length > maxLen || recipientId === user.userId)
          return fail('Некорректное сообщение')

        if (!(await areFriends(user.userId, recipientId))) return fail('Личные сообщения доступны только друзьям')

        const existing = clientId
          ? await prisma.directMessage.findUnique({
              where: { senderId_clientId: { senderId: user.userId, clientId } },
              include: dmMessageInclude
            })
          : null
        if (existing && existing.recipientId !== recipientId) return fail('Идентификатор сообщения уже использован')

        if (!existing && replyToId) {
          const original = await prisma.directMessage.findUnique({
            where: { id: replyToId },
            select: { senderId: true, recipientId: true }
          })
          const sameConversation =
            original &&
            ((original.senderId === user.userId && original.recipientId === recipientId) ||
              (original.senderId === recipientId && original.recipientId === user.userId))
          if (!sameConversation) return fail('Исходное сообщение не найдено в этой переписке')
        }

        const created = !existing
        const message =
          existing ??
          (await prisma.directMessage.create({
            data: {
              clientId: clientId || null,
              replyToId: replyToId || null,
              senderId: user.userId,
              recipientId,
              content: isE2E ? content : encryptDM(content), // E2E-блоб храним как есть; иначе at-rest
              attachmentUrl: attachment?.url ?? null,
              attachmentName: attachment?.name ?? null,
              attachmentType: attachment?.type ?? null,
              attachmentSize: attachment?.size ?? null
            },
            include: dmMessageInclude
          }))
        const out = dmMessageOutput(message)
        // Повторная попытка с тем же clientId тоже переотправляет событие:
        // клиенты дедуплицируют его по id, зато переживают потерянный ack/разрыв сети.
        io.to(`user:${recipientId}`).emit('dm_message', out)
        io.to(`user:${user.userId}`).emit('dm_message', out)
        if (created) {
          // Always target registered Android devices. A web/desktop foreground
          // socket is not evidence that the phone itself is in foreground.
          sendPushToUser(
            recipientId,
            {
              title: displayName,
              // E2E-текст серверу недоступен — шлём обезличенное уведомление (без содержимого)
              body: isE2E ? '🔒 Новое сообщение' : content || '📎 Вложение',
              data: {
                type: 'dm',
                fromUserId: user.userId,
                messageId: message.id,
                encrypted: isE2E ? '1' : '0',
                content: isE2E ? content : '',
                hasAttachment: attachment ? '1' : '0'
              }
            },
            'dm'
          ).catch(() => {})
        }
        ack?.({ ok: true, message: out })
      } catch (error) {
        console.error('socket "dm_send":', error)
        fail('Не удалось сохранить сообщение')
      }
    })

    on('dm_edit', async (payload: { messageId?: string; content?: string }, ack?: DmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId : ''
        const content = (payload?.content ?? '').trim()
        const isE2E = content.startsWith('e2e:')
        const maxLen = isE2E ? 8000 : 2000
        if (!messageId || !content || content.length > maxLen) return fail('Некорректный текст сообщения')

        const current = await prisma.directMessage.findUnique({ where: { id: messageId } })
        if (!current) return fail('Сообщение не найдено')
        if (current.senderId !== user.userId) return fail('Можно изменять только свои сообщения')
        if (current.deletedAt) return fail('Удалённое сообщение нельзя изменить')

        const message = await prisma.directMessage.update({
          where: { id: messageId },
          data: { content: isE2E ? content : encryptDM(content), editedAt: new Date() },
          include: dmMessageInclude
        })
        const out = dmMessageOutput(message)
        io.to(`user:${message.recipientId}`).emit('dm_message_updated', out)
        io.to(`user:${message.senderId}`).emit('dm_message_updated', out)
        ack?.({ ok: true, message: out })
      } catch (error) {
        console.error('socket "dm_edit":', error)
        fail('Не удалось изменить сообщение')
      }
    })

    on('dm_delete', async (payload: { messageId?: string }, ack?: DmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId : ''
        if (!messageId) return fail('Некорректное сообщение')

        const current = await prisma.directMessage.findUnique({ where: { id: messageId } })
        if (!current) return fail('Сообщение не найдено')
        if (current.senderId !== user.userId) return fail('Можно удалять только свои сообщения')

        const message = current.deletedAt
          ? await prisma.directMessage.findUniqueOrThrow({ where: { id: messageId }, include: dmMessageInclude })
          : (
              await prisma.$transaction([
                prisma.directMessageReaction.deleteMany({ where: { messageId } }),
                prisma.directMessage.update({
                  where: { id: messageId },
                  data: {
                    content: '',
                    deletedAt: new Date(),
                    pinned: false,
                    attachmentUrl: null,
                    attachmentName: null,
                    attachmentType: null,
                    attachmentSize: null
                  },
                  include: dmMessageInclude
                })
              ])
            )[1]
        const out = dmMessageOutput(message)
        io.to(`user:${message.recipientId}`).emit('dm_message_updated', out)
        io.to(`user:${message.senderId}`).emit('dm_message_updated', out)
        ack?.({ ok: true, message: out })
      } catch (error) {
        console.error('socket "dm_delete":', error)
        fail('Не удалось удалить сообщение')
      }
    })

    on('group_dm_pin_toggle', async (payload: { messageId?: string }, ack?: GroupDmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
        if (!messageId) return fail('Некорректное сообщение')
        const current = await prisma.groupDmMessage.findUnique({
          where: { id: messageId },
          include: { group: { select: { members: { select: { userId: true } } } } }
        })
        if (!current) return fail('Сообщение не найдено')
        if (!current.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
        if (current.deletedAt) return fail('Удалённое сообщение нельзя закрепить')

        const message = await prisma.groupDmMessage.update({
          where: { id: messageId },
          data: { pinned: !current.pinned },
          include: groupDmMessageInclude
        })
        for (const member of current.group.members) {
          io.to(`user:${member.userId}`).emit(
            'group_dm_message_updated',
            groupDmMessageOutput(message, member.userId)
          )
        }
        ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
      } catch (error) {
        console.error('socket "group_dm_pin_toggle":', error)
        fail('Не удалось изменить закрепление')
      }
    })

    // Реакции в личке: повторный выбор того же эмодзи снимает свою реакцию.
    on(
      'dm_reaction_toggle',
      async (payload: { messageId?: string; emoji?: string }, ack?: DmReactionAck) => {
        const fail = (error: string) => ack?.({ ok: false, error })
        try {
          const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
          const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : ''
          if (!messageId || !DM_REACTION_EMOJIS.has(emoji)) return fail('Недоступная реакция')

          const message = await prisma.directMessage.findUnique({
            where: { id: messageId },
            select: { senderId: true, recipientId: true, deletedAt: true }
          })
          if (!message) return fail('Сообщение не найдено')
          if (message.senderId !== user.userId && message.recipientId !== user.userId)
            return fail('Нет доступа к сообщению')
          if (message.deletedAt) return fail('Нельзя реагировать на удалённое сообщение')

          const key = { messageId_userId_emoji: { messageId, userId: user.userId, emoji } }
          const existing = await prisma.directMessageReaction.findUnique({ where: key, select: { id: true } })
          if (existing) {
            await prisma.directMessageReaction.delete({ where: { id: existing.id } })
          } else {
            await prisma.directMessageReaction.create({ data: { messageId, userId: user.userId, emoji } })
          }

          const rows = await prisma.directMessageReaction.findMany({
            where: { messageId },
            select: { emoji: true, userId: true },
            orderBy: { createdAt: 'asc' }
          })
          const forSender = summarizeDmReactions(rows, message.senderId)
          const forRecipient = summarizeDmReactions(rows, message.recipientId)
          io.to(`user:${message.senderId}`).emit('dm_reactions_updated', { messageId, reactions: forSender })
          io.to(`user:${message.recipientId}`).emit('dm_reactions_updated', { messageId, reactions: forRecipient })
          ack?.({ ok: true, messageId, reactions: summarizeDmReactions(rows, user.userId) })
        } catch (error) {
          console.error('socket "dm_reaction_toggle":', error)
          fail('Не удалось изменить реакцию')
        }
      }
    )

    // Сообщение в малом групповом диалоге. Содержимое защищаем at-rest;
    // полноценное групповое E2EE потребует отдельного управления ключами группы.
    on('group_dm_send', async (payload: GroupDmSendPayload, ack?: GroupDmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const groupId = typeof payload?.groupId === 'string' ? payload.groupId.trim() : ''
        const content = (payload?.content ?? '').trim()
        const attachment = sanitizeAttachment(payload?.attachment, user.userId)
        const clientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : ''
        const replyToId = typeof payload?.replyToId === 'string' ? payload.replyToId.trim() : ''
        if (!groupId || (!content && !attachment) || content.length > 2000)
          return fail('Некорректное сообщение')
        if (clientId && !/^[A-Za-z0-9:_-]{8,80}$/.test(clientId))
          return fail('Некорректный идентификатор сообщения')
        if (replyToId && !/^[A-Za-z0-9_-]{8,80}$/.test(replyToId))
          return fail('Некорректная ссылка на сообщение')

        const group = await prisma.groupDm.findUnique({
          where: { id: groupId },
          select: { members: { select: { userId: true } } }
        })
        if (!group || !group.members.some((member) => member.userId === user.userId))
          return fail('Нет доступа к группе')

        const existing = clientId
          ? await prisma.groupDmMessage.findUnique({
              where: { senderId_clientId: { senderId: user.userId, clientId } },
              include: groupDmMessageInclude
            })
          : null
        if (existing && existing.groupId !== groupId) return fail('Идентификатор сообщения уже использован')

        if (!existing && replyToId) {
          const original = await prisma.groupDmMessage.findUnique({
            where: { id: replyToId },
            select: { groupId: true }
          })
          if (!original || original.groupId !== groupId)
            return fail('Исходное сообщение не найдено в этой группе')
        }

        const message =
          existing ??
          (await prisma.$transaction(async (tx) => {
            const created = await tx.groupDmMessage.create({
              data: {
                clientId: clientId || null,
                replyToId: replyToId || null,
                groupId,
                senderId: user.userId,
                content: encryptDM(content),
                attachmentUrl: attachment?.url ?? null,
                attachmentName: attachment?.name ?? null,
                attachmentType: attachment?.type ?? null,
                attachmentSize: attachment?.size ?? null
              },
              include: groupDmMessageInclude
            })
            await tx.groupDm.update({ where: { id: groupId }, data: { updatedAt: new Date() } })
            return created
          }))
        for (const member of group.members) {
          io.to(`user:${member.userId}`).emit('group_dm_message', groupDmMessageOutput(message, member.userId))
        }
        ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
      } catch (error) {
        console.error('socket "group_dm_send":', error)
        fail('Не удалось отправить сообщение')
      }
    })

    on('group_dm_edit', async (payload: { messageId?: string; content?: string }, ack?: GroupDmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
        const content = (payload?.content ?? '').trim()
        if (!messageId || !content || content.length > 2000) return fail('Некорректный текст сообщения')

        const current = await prisma.groupDmMessage.findUnique({
          where: { id: messageId },
          include: { group: { select: { members: { select: { userId: true } } } } }
        })
        if (!current) return fail('Сообщение не найдено')
        if (!current.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
        if (current.senderId !== user.userId) return fail('Можно изменять только свои сообщения')
        if (current.deletedAt) return fail('Удалённое сообщение нельзя изменить')

        const message = await prisma.groupDmMessage.update({
          where: { id: messageId },
          data: { content: encryptDM(content), editedAt: new Date() },
          include: groupDmMessageInclude
        })
        for (const member of current.group.members) {
          io.to(`user:${member.userId}`).emit(
            'group_dm_message_updated',
            groupDmMessageOutput(message, member.userId)
          )
        }
        ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
      } catch (error) {
        console.error('socket "group_dm_edit":', error)
        fail('Не удалось изменить сообщение')
      }
    })

    on('group_dm_delete', async (payload: { messageId?: string }, ack?: GroupDmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
        if (!messageId) return fail('Некорректное сообщение')

        const current = await prisma.groupDmMessage.findUnique({
          where: { id: messageId },
          include: { group: { select: { members: { select: { userId: true } } } } }
        })
        if (!current) return fail('Сообщение не найдено')
        if (!current.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
        if (current.senderId !== user.userId) return fail('Можно удалять только свои сообщения')

        const message = current.deletedAt
          ? await prisma.groupDmMessage.findUniqueOrThrow({ where: { id: messageId }, include: groupDmMessageInclude })
          : (
              await prisma.$transaction([
                prisma.groupDmMessageReaction.deleteMany({ where: { messageId } }),
                prisma.groupDmMessage.update({
                  where: { id: messageId },
                  data: {
                    content: '',
                    deletedAt: new Date(),
                    pinned: false,
                    attachmentUrl: null,
                    attachmentName: null,
                    attachmentType: null,
                    attachmentSize: null
                  },
                  include: groupDmMessageInclude
                })
              ])
            )[1]
        for (const member of current.group.members) {
          io.to(`user:${member.userId}`).emit(
            'group_dm_message_updated',
            groupDmMessageOutput(message, member.userId)
          )
        }
        ack?.({ ok: true, message: groupDmMessageOutput(message, user.userId) })
      } catch (error) {
        console.error('socket "group_dm_delete":', error)
        fail('Не удалось удалить сообщение')
      }
    })

    on(
      'group_dm_reaction_toggle',
      async (payload: { messageId?: string; emoji?: string }, ack?: DmReactionAck) => {
        const fail = (error: string) => ack?.({ ok: false, error })
        try {
          const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
          const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : ''
          if (!messageId || !DM_REACTION_EMOJIS.has(emoji)) return fail('Недоступная реакция')

          const message = await prisma.groupDmMessage.findUnique({
            where: { id: messageId },
            select: {
              deletedAt: true,
              group: { select: { members: { select: { userId: true } } } }
            }
          })
          if (!message) return fail('Сообщение не найдено')
          if (!message.group.members.some((member) => member.userId === user.userId)) return fail('Нет доступа к группе')
          if (message.deletedAt) return fail('Нельзя реагировать на удалённое сообщение')

          const key = { messageId_userId_emoji: { messageId, userId: user.userId, emoji } }
          const existing = await prisma.groupDmMessageReaction.findUnique({ where: key, select: { id: true } })
          if (existing) await prisma.groupDmMessageReaction.delete({ where: { id: existing.id } })
          else await prisma.groupDmMessageReaction.create({ data: { messageId, userId: user.userId, emoji } })

          const rows = await prisma.groupDmMessageReaction.findMany({
            where: { messageId },
            select: { emoji: true, userId: true },
            orderBy: { createdAt: 'asc' }
          })
          for (const member of message.group.members) {
            io.to(`user:${member.userId}`).emit('group_dm_reactions_updated', {
              messageId,
              reactions: summarizeGroupDmReactions(rows, member.userId)
            })
          }
          ack?.({ ok: true, messageId, reactions: summarizeGroupDmReactions(rows, user.userId) })
        } catch (error) {
          console.error('socket "group_dm_reaction_toggle":', error)
          fail('Не удалось изменить реакцию')
        }
      }
    )

    // --- «Печатает…» (эфемерно, ничего не храним) ---
    on('typing', (p?: { channelId?: string }) => {
      const channelId = p?.channelId
      if (!channelId) return
      // socket.to(room) — всем в канале, КРОМЕ отправителя
      socket.to(`channel:${channelId}`).emit('typing', { channelId, userId: user.userId, name: displayName })
    })
    on('dm_typing', async (p?: { toUserId?: string }) => {
      const toUserId = p?.toUserId
      if (!toUserId || !(await areFriends(user.userId, toUserId))) return
      io.to(`user:${toUserId}`).emit('dm_typing', { fromUserId: user.userId, name: displayName })
    })

    // --- Звонки 1-на-1 (голос). Сигналинг-реле; медиа — в TarnMedia-комнате dmcall:* ---
    on('call_invite', async (p?: { toUserId?: string; room?: string }) => {
      const toUserId = p?.toUserId
      const existingRoom = p?.room
      if (!toUserId || toUserId === user.userId) return
      if (!(await areFriends(user.userId, toUserId))) return // звать можно только своих друзей

      const callersCall = Array.from(activeCalls.values()).find((call) => call.participants.has(user.userId))
      let room = dmRoom(user.userId, toUserId)
      if (existingRoom?.startsWith('dmcall:')) {
        const existingCall = activeCalls.get(existingRoom)
        if (!existingCall?.participants.has(user.userId)) return
        room = existingRoom
      } else if (callersCall) {
        // Уже находясь в звонке, нельзя незаметно открыть вторую комнату.
        socket.emit('call_unavailable', { toUserId, reason: 'already_in_call' })
        return
      }

      const targetBusy = Array.from(activeCalls.values()).some(
        (call) => call.participants.has(toUserId) || call.invites.has(toUserId)
      )
      if (targetBusy) {
        socket.emit('call_unavailable', { toUserId, reason: 'busy' })
        return
      }

      let call = activeCalls.get(room)
      if (!call) {
        call = {
          room,
          participants: new Set<string>(),
          sockets: new Set<string>(),
          invites: new Map<string, string>(),
          inviteTimers: new Map<string, NodeJS.Timeout>()
        }
        activeCalls.set(room, call)
      }

      call.invites.set(toUserId, user.userId)
      socket.join(`call:${room}`)
      call.participants.add(user.userId)
      call.sockets.add(socket.id)

      grantCallAccess(room, user.userId)
      grantCallAccess(room, toUserId)

      const from: CallFrom = {
        id: user.userId,
        username: user.username,
        displayName,
        avatarUrl: socket.data.avatarUrl ?? null
      }
      const pushCall = () =>
        sendPushToUser(
          toUserId,
          { title: 'Входящий звонок', body: `${displayName} звонит вам`, data: { type: 'call', fromUserId: user.userId, room } },
          'call'
        ).catch(() => {})

      if (!hasForeground(toUserId)) {
        if (!pushEnabled()) {
          clearCallInvite(call, toUserId)
          closeCall(call, user.userId, false)
          socket.emit('call_unavailable', { toUserId, reason: 'offline' })
          return
        }
        const timer = scheduleInviteTimeout(call, toUserId, user.userId)
        pendingCalls.set(toUserId, { from, room, timer })
        pushCall()
        socket.emit('call_ringing', { toUserId, room })
        return
      }

      // Foreground Android also gets a system notification; web/desktop clients
      // have no registered FCM token, so this remains a no-op for them.
      pushCall()
      scheduleInviteTimeout(call, toUserId, user.userId)
      io.to(`user:${toUserId}`).emit('incoming_call', { from, room })
      socket.emit('call_ringing', { toUserId, room })
    })
    on('call_accept', async (p?: { toUserId?: string; room?: string }) => {
      const toUserId = p?.toUserId
      let room = p?.room
      if (!toUserId) return
      if (!room) {
        room = dmRoom(user.userId, toUserId)
      }
      if (!room.startsWith('dmcall:')) return
      if (!(await areFriends(user.userId, toUserId))) return

      const call = activeCalls.get(room)
      if (!call || call.invites.get(user.userId) !== toUserId) return

      clearCallInvite(call, user.userId)
      grantCallAccess(room, user.userId)
      socket.join(`call:${room}`)
      call.participants.add(user.userId)
      call.sockets.add(socket.id)

      socket.to(`call:${room}`).emit('call_accepted', { from: user.userId, room })
    })
    on('call_decline', async (p?: { toUserId?: string; room?: string }) => {
      const toUserId = p?.toUserId
      let room = p?.room || (toUserId ? dmRoom(user.userId, toUserId) : undefined)
      if (!toUserId || !room) return
      if (!(await areFriends(user.userId, toUserId))) return

      const call = activeCalls.get(room)
      if (!call || call.invites.get(user.userId) !== toUserId) return

      clearCallInvite(call, user.userId)
      io.to(`user:${toUserId}`).emit('call_declined', { from: user.userId, room })
      if (call.participants.size <= 1 && call.invites.size === 0) closeCall(call, user.userId, false)
    })
    on('call_cancel', async (p?: { toUserId?: string; room?: string }) => {
      const toUserId = p?.toUserId
      let room = p?.room || (toUserId ? dmRoom(user.userId, toUserId) : undefined)
      if (!toUserId || !room) return
      if (!(await areFriends(user.userId, toUserId))) return

      const call = activeCalls.get(room)
      if (!call || !call.participants.has(user.userId) || !call.sockets.has(socket.id)) return

      if (call.invites.get(toUserId) === user.userId) {
        clearCallInvite(call, toUserId)
        io.to(`user:${toUserId}`).emit('call_canceled', { from: user.userId, room })
        if (call.participants.size <= 1 && call.invites.size === 0) closeCall(call, user.userId, false)
        return
      }

      // Ответ мог прийти одновременно с локальной ошибкой медиа-подключения. В этом случае
      // cancel превращается в обычный выход инициатора из уже принятого звонка.
      const participantLeft = removeCallSocket(call, socket.id, user.userId, user.username)
      if (!participantLeft) return
      cancelInvitesFrom(call, user.userId)
      if (call.participants.size <= 1) closeCall(call, user.userId)
      else socket.to(`call:${call.room}`).emit('call_participant_left', { userId: user.userId, room: call.room })
    })
    on('call_end', async (p?: { toUserId?: string; room?: string }) => {
      const room = p?.room

      let call: CallState | undefined
      if (room) {
        call = activeCalls.get(room)
      } else {
        for (const c of activeCalls.values()) {
          if (c.sockets.has(socket.id)) {
            call = c
            break
          }
        }
      }

      if (!call) return
      if (!call.sockets.has(socket.id) || !call.participants.has(user.userId)) return

      socket.leave(`call:${call.room}`)
      const participantLeft = removeCallSocket(call, socket.id, user.userId, user.username)
      if (!participantLeft) return
      cancelInvitesFrom(call, user.userId)

      if (call.participants.size <= 1) {
        closeCall(call, user.userId)
      } else {
        socket.to(`call:${call.room}`).emit('call_participant_left', { userId: user.userId, room: call.room })
      }
    })

    // --- Голос ---
    on('voice_join', async (
      channelId?: string,
      acknowledge?: (result: { ok: true } | { ok: false; error: string }) => void
    ) => {
      const reject = (error: string) => acknowledge?.({ ok: false, error })
      if (!channelId) return reject('Не указана голосовая комната')
      // Встать в голосовой канал может только участник его сервера (или админ).
      // Защита: проверяем также тип канала (должен быть 'voice')
      const channel = await prisma.channel.findUnique({
        where: { id: channelId },
        select: { serverId: true, type: true }
      })
      if (!channel || channel.type !== 'voice') return reject('Голосовая комната не найдена')
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
        })
        if (!member) return reject('Нет доступа к этой голосовой комнате')
      }
      if (voiceRooms.get(channelId)?.has(socket.id)) {
        grantMediaPresence(channelId, user.userId, socket.id)
        acknowledge?.({ ok: true })
        return
      }
      ejectUserFromVoiceAndSpatial(user.userId, socket.id)
      removeFromVoice(socket.id)
      for (const previousRoom of removeFromSpatial(socket.id)) {
        socket.leave(`spatialroom:${previousRoom}`)
        io.to(`spatialroom:${previousRoom}`).emit('spatial_left', { userId: user.userId })
      }
      socket.data.spatialRoom = undefined
      if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map())
      voiceRooms.get(channelId)!.set(socket.id, { userId: user.userId, username: user.username, displayName })
      grantMediaPresence(channelId, user.userId, socket.id)
      acknowledge?.({ ok: true })
      broadcastVoiceState(io)
    })

    on('voice_leave', () => {
      if (removeFromVoice(socket.id)) broadcastVoiceState(io)
    })

    // --- Пространственная аудио-комната ---
    // Вход: room = "spatial:<serverId>", участник только сообщества (или админ). Шлём всем в
    // комнате полный список позиций (spatial_state), новичок попадает в общую картину.
    on('spatial_join', async (
      p?: { room?: string; x?: number; y?: number },
      acknowledge?: (result: { ok: true } | { ok: false; error: string }) => void
    ) => {
      const reject = (error: string) => acknowledge?.({ ok: false, error })
      const room = p?.room
      if (!room || !room.startsWith('spatial:')) return reject('Некорректная пространственная комната')
      const serverId = room.slice('spatial:'.length)
      if (!serverId) return reject('Некорректная пространственная комната')
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId } }
        })
        if (!member) return reject('Нет доступа к этой комнате')
      }

      // Защита: ограничение на 50 участников в пространственной комнате
      if (!spatialRooms.has(room)) spatialRooms.set(room, new Map())
      const sRoom = spatialRooms.get(room)!
      const existing = sRoom.get(socket.id)
      if (existing) {
        existing.x = clamp01(p?.x)
        existing.y = clamp01(p?.y)
        grantMediaPresence(room, user.userId, socket.id)
        acknowledge?.({ ok: true })
        io.to(`spatialroom:${room}`).emit('spatial_state', { room, peers: spatialList(room) })
        return
      }

      const replaceable = Array.from(sRoom.values()).filter((member) => member.userId === user.userId).length
      if (sRoom.size - replaceable >= 50) {
        socket.emit('spatial_force_leave', { room, reason: 'room_full' })
        return reject('Комната заполнена')
      }
      const ejected = ejectUserFromVoiceAndSpatial(user.userId, socket.id)
      if (removeFromVoice(socket.id)) broadcastVoiceState(io)
      // выйти из предыдущей пространственной комнаты (одна за раз)
      for (const r of removeFromSpatial(socket.id)) {
        socket.leave(`spatialroom:${r}`)
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }
      const me: SpatialMember = {
        userId: user.userId,
        username: user.username,
        name: displayName,
        avatarUrl: (socket.data.avatarUrl as string | null) ?? null,
        x: clamp01(p?.x),
        y: clamp01(p?.y)
      }
      sRoom.set(socket.id, me)
      grantMediaPresence(room, user.userId, socket.id)
      socket.data.spatialRoom = room
      socket.join(`spatialroom:${room}`)
      acknowledge?.({ ok: true })
      io.to(`spatialroom:${room}`).emit('spatial_state', { room, peers: spatialList(room) })
      if (ejected) {
        broadcastVoiceState(io)
      }
    })

    // Движение: обновляем свою позицию и шлём остальным лёгкое spatial_moved (без полного списка).
    on('spatial_move', (p?: { x?: number; y?: number }) => {
      const room = socket.data.spatialRoom as string | undefined
      if (!room) return
      const me = spatialRooms.get(room)?.get(socket.id)
      if (!me) return
      me.x = clamp01(p?.x)
      me.y = clamp01(p?.y)
      socket.to(`spatialroom:${room}`).emit('spatial_moved', { userId: user.userId, x: me.x, y: me.y })
    })

    on('spatial_leave', () => {
      for (const r of removeFromSpatial(socket.id)) {
        socket.leave(`spatialroom:${r}`)
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }
      socket.data.spatialRoom = undefined
    })

    // Реакция-эмодзи: всплывает над аватаром у всех в комнате (эфемерно, ничего не храним).
    on('spatial_react', (p?: { emoji?: string }) => {
      const room = socket.data.spatialRoom as string | undefined
      if (!room) return
      const emoji = typeof p?.emoji === 'string' ? p.emoji.slice(0, 8) : ''
      if (!emoji) return
      socket.to(`spatialroom:${room}`).emit('spatial_reaction', { userId: user.userId, emoji })
    })

    on('disconnect', () => {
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
        schedulePresenceOffline(user.userId, userForPresence)
      }
      io.emit('presence', presenceList())

      if (removeFromVoice(socket.id)) broadcastVoiceState(io)
      for (const r of removeFromSpatial(socket.id)) {
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }

      for (const call of Array.from(activeCalls.values())) {
        if (!call.sockets.has(socket.id)) continue
        const participantLeft = removeCallSocket(call, socket.id, user.userId, user.username)
        if (!participantLeft) continue
        cancelInvitesFrom(call, user.userId)

        if (call.participants.size <= 1) {
          closeCall(call, user.userId)
        } else {
          socket.to(`call:${call.room}`).emit('call_participant_left', {
            userId: user.userId,
            room: call.room
          })
        }
      }

      console.log(`❌ ${user.username} отключился`)
    })
  })
}

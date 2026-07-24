import type { Server } from 'socket.io'
import { areFriends } from '../lib/friendship'
import { sendPushToUser, pushEnabled } from '../lib/push'
import { grantCallAccess, revokeCallAccess, revokeCallRoom } from '../lib/callGrants'
import { deleteMediaRoom, removeUserFromMediaRoom } from '../lib/mediaAdmin'
import type { SocketContext } from './context'
import { hasForeground, isConnected } from './presence'

interface CallState {
  room: string
  participants: Set<string> // userId
  sockets: Set<string>      // socketId
  invites: Map<string, string> // invitee userId -> inviter userId
  inviteTimers: Map<string, NodeJS.Timeout>
}
const activeCalls = new Map<string, CallState>()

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

// Имя TarnMedia-комнаты для звонка пары (детерминированно — обе стороны вычисляют одинаково)
function dmRoom(a: string, b: string): string {
  return 'dmcall:' + [a, b].sort().join('_')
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

function closeCall(io: Server, call: CallState, fromUserId: string, notify = true) {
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

function removeCallSocket(io: Server, call: CallState, socketId: string, userId: string, username?: string): boolean {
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

function cancelInvitesFrom(io: Server, call: CallState, inviterId: string) {
  for (const [inviteeId, senderId] of Array.from(call.invites.entries())) {
    if (senderId !== inviterId) continue
    io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
    clearCallInvite(call, inviteeId)
  }
}

function scheduleInviteTimeout(io: Server, call: CallState, inviteeId: string, inviterId: string): NodeJS.Timeout {
  const previous = call.inviteTimers.get(inviteeId)
  if (previous) clearTimeout(previous)
  const timer = setTimeout(() => {
    if (call.invites.get(inviteeId) !== inviterId) return
    clearCallInvite(call, inviteeId)
    io.to(`user:${inviterId}`).emit('call_unavailable', { toUserId: inviteeId, reason: 'timeout' })
    io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
    if (call.participants.size <= 1 && call.invites.size === 0) closeCall(io, call, inviterId, false)
  }, PENDING_CALL_TTL)
  call.inviteTimers.set(inviteeId, timer)
  return timer
}

// Если на нас «висит» звонок (звонили push-ом, пока приложение было закрыто) —
// доставляем входящий звонок сейчас, когда соединение установлено или приложение
// вернулось из фона.
export function deliverPendingCall({ socket, user }: SocketContext) {
  const pending = pendingCalls.get(user.userId)
  if (!pending) return
  pendingCalls.delete(user.userId)
  const call = activeCalls.get(pending.room)
  if (call?.invites.get(user.userId) === pending.from.id && isConnected(pending.from.id)) {
    socket.emit('incoming_call', { from: pending.from, room: pending.room })
  }
}

// Звонки 1-на-1 (голос). Сигналинг-реле; медиа — в TarnMedia-комнате dmcall:*
export function registerCallHandlers({ io, socket, user, displayName, on }: SocketContext) {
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
        closeCall(io, call, user.userId, false)
        socket.emit('call_unavailable', { toUserId, reason: 'offline' })
        return
      }
      const timer = scheduleInviteTimeout(io, call, toUserId, user.userId)
      pendingCalls.set(toUserId, { from, room, timer })
      pushCall()
      socket.emit('call_ringing', { toUserId, room })
      return
    }

    // Foreground Android also gets a system notification; web/desktop clients
    // have no registered FCM token, so this remains a no-op for them.
    pushCall()
    scheduleInviteTimeout(io, call, toUserId, user.userId)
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
    if (call.participants.size <= 1 && call.invites.size === 0) closeCall(io, call, user.userId, false)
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
      if (call.participants.size <= 1 && call.invites.size === 0) closeCall(io, call, user.userId, false)
      return
    }

    // Ответ мог прийти одновременно с локальной ошибкой медиа-подключения. В этом случае
    // cancel превращается в обычный выход инициатора из уже принятого звонка.
    const participantLeft = removeCallSocket(io, call, socket.id, user.userId, user.username)
    if (!participantLeft) return
    cancelInvitesFrom(io, call, user.userId)
    if (call.participants.size <= 1) closeCall(io, call, user.userId)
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
    const participantLeft = removeCallSocket(io, call, socket.id, user.userId, user.username)
    if (!participantLeft) return
    cancelInvitesFrom(io, call, user.userId)

    if (call.participants.size <= 1) {
      closeCall(io, call, user.userId)
    } else {
      socket.to(`call:${call.room}`).emit('call_participant_left', { userId: user.userId, room: call.room })
    }
  })
}

export function cleanupCallsOnDisconnect({ io, socket, user }: SocketContext) {
  for (const call of Array.from(activeCalls.values())) {
    if (!call.sockets.has(socket.id)) continue
    const participantLeft = removeCallSocket(io, call, socket.id, user.userId, user.username)
    if (!participantLeft) continue
    cancelInvitesFrom(io, call, user.userId)

    if (call.participants.size <= 1) {
      closeCall(io, call, user.userId)
    } else {
      socket.to(`call:${call.room}`).emit('call_participant_left', {
        userId: user.userId,
        room: call.room
      })
    }
  }
}

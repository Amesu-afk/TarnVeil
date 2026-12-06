import type { Server, Socket } from 'socket.io'
import { prisma } from '../lib/prisma'
import { canContact } from '../lib/friendship'
import { isBlocked, blockedAmong } from '../lib/blocks'
import { sendPushToUser, hasPushTarget } from '../lib/push'
import { recordMissedCall } from '../lib/missedCall'
import { grantCallAccess, revokeCallAccess, revokeCallRoom } from '../lib/callGrants'
import { deleteMediaRoom, removeUserFromMediaRoom } from '../lib/mediaAdmin'
import type { SocketContext, SocketUser } from './context'
import { hasForeground, isConnected, recentlyDisconnected } from './presence'
import { broadcastVoiceState, ejectUserFromVoiceAndSpatial, removeFromSpatial, removeFromVoice } from './mediaRooms'

interface CallState {
  room: string
  participants: Set<string> // userId
  sockets: Set<string>      // socketId
  invites: Map<string, string> // invitee userId -> inviter userId
  inviteTimers: Map<string, NodeJS.Timeout>
  // У persistent-звонка нет второго участника, но и вечно висеть он не должен:
  // таймер закрывает комнату, если за отведённое время никто не присоединился.
  waitingTimer?: NodeJS.Timeout
  // Invitation history is separate from ringing and from media access.
  peers: Map<string, string> // userId -> conversation peer userId
  groupId?: string
}
const activeCalls = new Map<string, CallState>()
const pendingDepartures = new Map<string, Promise<void>>()
const CALL_RECONNECT_GRACE_MS = 15_000
interface PendingCallReconnect {
  io: Server
  call: CallState
  socket: Socket
  socketId: string
  userId: string
  username: string
  token: unknown
  sid?: string
  sessionVersion?: number
  supportsPersistentCalls: boolean
  timer: NodeJS.Timeout
}
const pendingCallReconnects = new Map<string, PendingCallReconnect>()

// Ожидающие звонки для тех, кто был офлайн в момент вызова (приложение закрыто).
// Шлём push и держим входящее приглашение до ответа или таймаута. После таймаута
// сама комната остаётся доступной через call_list / call_join. calleeId -> приглашение.
interface CallFrom {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
}
const pendingCalls = new Map<string, { from: CallFrom; room: string; timer: NodeJS.Timeout }>()
const PENDING_CALL_TTL = 45000 // 45с гудков; срок не ограничивает жизнь комнаты
// Сколько звонивший ждёт в одиночестве, если собеседник офлайн/не отвечает.
// Для legacy-клиентов звонок закрывается сразу, это только для persistent.
const PERSISTENT_WAITING_TTL = 5 * 60_000

// Ответ на звонок закрепляет медиа-доступ за конкретной сессией устройства.
// Пользовательский грант приглашения снимается, иначе второе (замороженное)
// устройство могло бы запросить токен и войти в SFU отдельным участником.
function grantAcceptedCallAccess(room: string, userId: string, sessionId?: string | null) {
  revokeCallAccess(room, userId)
  grantCallAccess(room, userId, sessionId)
}

function notifyCallsChanged(io: Server, call: CallState) {
  // Invalidation carries no call metadata; call_list rechecks current access.
  for (const userId of call.peers.keys()) io.to(`user:${userId}`).emit('calls_changed')
}

// 4.0.2 clients request call_list on connection; older clients cannot display a waiting call.
function supportsPersistentCalls(io: Server, call: CallState): boolean {
  return Array.from(call.sockets).some(id => io.sockets.sockets.get(id)?.data.supportsPersistentCalls === true)
}

function legacyCallShouldEnd(io: Server, call: CallState): boolean {
  return call.participants.size === 1 && call.invites.size === 0 && !supportsPersistentCalls(io, call)
}

async function canJoinCall(call: CallState, userId: string): Promise<boolean> {
  if (call.groupId) {
    const member = await prisma.groupDmMember.findUnique({
      where: { groupId_userId: { groupId: call.groupId, userId } }, select: { id: true },
    })
    if (!member) return false
  } else {
    const peerId = call.peers.get(userId)
    if (!peerId || !(await canContact(userId, peerId))) return false
  }
  return (await blockedAmong(userId, Array.from(call.participants))).size === 0
}

function waitForParticipants(io: Server, call: CallState, reason: string) {
  if (call.participants.size === 1) {
    io.to(`call:${call.room}`).emit('call_waiting', { room: call.room, reason })
    // Persistent-звонок ждёт, но не бесконечно. Таймер перепроверяет состояние
    // на момент срабатывания: если кто-то присоединился или появился инвайт,
    // он просто снимается, а следующий вызов waitForParticipants заведёт новый.
    if (supportsPersistentCalls(io, call) && !call.waitingTimer) {
      call.waitingTimer = setTimeout(() => {
        call.waitingTimer = undefined
        if (activeCalls.get(call.room) !== call) return
        if (call.participants.size !== 1 || call.invites.size > 0) return
        const [callerId] = call.participants
        io.to(`call:${call.room}`).emit('call_unavailable', { reason: 'timeout', room: call.room })
        closeCall(io, call, callerId, false)
      }, PERSISTENT_WAITING_TTL)
      call.waitingTimer.unref()
    }
  }
  notifyCallsChanged(io, call)
}

// Имя TarnMedia-комнаты для звонка пары (детерминированно — обе стороны вычисляют одинаково)
function dmRoom(a: string, b: string): string {
  return 'dmcall:' + [a, b].sort().join('_')
}

// Комната звонка в групповом чате. Префикс `dmcall:` обязателен: по нему и клиент, и
// проверки ниже отличают комнату звонка от голосового канала сообщества.
function groupRoom(groupId: string): string {
  return 'dmcall:gdm_' + groupId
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
  if (call.waitingTimer) {
    clearTimeout(call.waitingTimer)
    call.waitingTimer = undefined
  }
  for (const [socketId, pending] of pendingCallReconnects) {
    if (pending.call !== call) continue
    clearTimeout(pending.timer)
    pendingCallReconnects.delete(socketId)
  }
  for (const timer of call.inviteTimers.values()) clearTimeout(timer)
  for (const inviteeId of call.invites.keys()) {
    io.to(`user:${inviteeId}`).emit('call_canceled', { from: fromUserId, room: call.room })
    const pending = pendingCalls.get(inviteeId)
    if (pending?.room === call.room) pendingCalls.delete(inviteeId)
  }
  call.inviteTimers.clear()
  call.invites.clear()

  if (notify) io.to(`call:${call.room}`).emit('call_ended', { from: fromUserId, room: call.room })
  for (const socketId of call.sockets) {
    void io.sockets.sockets.get(socketId)?.leave(`call:${call.room}`)
  }
  activeCalls.delete(call.room)
  notifyCallsChanged(io, call)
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
  const departureKey = `${call.room}::${userId}`
  const departure = removeUserFromMediaRoom(call.room, userId, username).catch(() => {})
  pendingDepartures.set(departureKey, departure)
  void departure.finally(() => {
    if (pendingDepartures.get(departureKey) === departure) pendingDepartures.delete(departureKey)
  })
  return true
}

// Один пользователь — один сокет в звонке.
//
// У голосовых каналов этот инвариант есть с самого начала (voice.ts зовёт
// ejectUserFromVoiceAndSpatial), а у личных звонков его не было, и вот чем это
// оборачивалось. Приглашение летит в `user:<id>`, то есть звонит на ВСЕХ устройствах,
// а `call_accepted` уходил только в `call:<room>` — куда второй сокет ещё не вошёл.
// Он продолжал звонить, трубку можно было взять и там, и тогда один и тот же человек
// оказывался в звонке дважды. В SFU это ДВА разных участника, потому что
// `participantId` уникален на сессию (mediaSessions.ts), — и собеседник слышал голос
// продублированным, второй раз тише, с микрофона того устройства, что подальше.
//
// Выселяется старый сокет, а не отвергается новый: «взял трубку на другом устройстве»
// — обычное действие, и вести себя оно должно как переход, а не как отказ.
//
// Права доступа при этом НЕ трогаются: пользователь остаётся участником звонка, у него
// просто меняется устройство. Снимать грант должен только `removeCallSocket`, который
// для этого и проверяет, не остался ли у пользователя другой сокет.
function claimCallSocket(io: Server, socket: Socket, call: CallState, userId: string) {
  for (const socketId of Array.from(call.sockets)) {
    if (socketId === socket.id) continue
    const other = io.sockets.sockets.get(socketId)
    if (other?.data.user?.userId !== userId) continue
    call.sockets.delete(socketId)
    void other.leave(`call:${call.room}`)
    other.emit('call_force_leave', { room: call.room })
  }
  call.sockets.add(socket.id)
}

function cancelInvitesFrom(io: Server, call: CallState, inviterId: string) {
  for (const [inviteeId, senderId] of Array.from(call.invites.entries())) {
    if (senderId !== inviterId) continue
    io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
    clearCallInvite(call, inviteeId)
    // Звонивший бросил трубку раньше ответа — для вызываемого это пропущенный.
    void recordMissedCall(inviterId, inviteeId)
  }
}

// Общий хвост для «участник ушёл из звонка» (отмена/завершение/дисконнект): снять его
// сокет, отменить его исходящие приглашения, и либо закрыть звонок (был последним),
// либо оповестить остальных. Раньше эта последовательность была продублирована трижды
// и рисковала разойтись (например, забыть cancelInvitesFrom в одной из копий).
function handleParticipantLeft(
  io: Server,
  socket: Socket,
  call: CallState,
  userId: string,
  username?: string
): boolean {
  const participantLeft = removeCallSocket(io, call, socket.id, userId, username)
  if (!participantLeft) return false
  cancelInvitesFrom(io, call, userId)
  if (call.participants.size === 0 || (call.participants.size === 1 && !supportsPersistentCalls(io, call))) {
    closeCall(io, call, userId)
  } else {
    socket.to(`call:${call.room}`).emit('call_participant_left', { userId, room: call.room, remaining: call.participants.size })
    waitForParticipants(io, call, 'participant_left')
  }
  return true
}

function scheduleInviteTimeout(io: Server, call: CallState, inviteeId: string, inviterId: string): NodeJS.Timeout {
  const previous = call.inviteTimers.get(inviteeId)
  if (previous) clearTimeout(previous)
  const timer = setTimeout(() => {
    if (call.invites.get(inviteeId) !== inviterId) return
    clearCallInvite(call, inviteeId)
    io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
    void recordMissedCall(inviterId, inviteeId)
    if (legacyCallShouldEnd(io, call)) {
      io.to(`call:${call.room}`).emit('call_unavailable', { toUserId: inviteeId, reason: 'timeout', room: call.room })
      closeCall(io, call, inviterId, false)
    } else {
      waitForParticipants(io, call, 'timeout')
    }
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
  // Раньше здесь требовался isConnected(pending.from.id), и секундный обрыв у
  // звонившего навсегда терял приглашение: callee возвращался из фона и не видел
  // звонок. Живое приглашение в комнате — достаточное доказательство, что звонок
  // ещё актуален; отменённый звонок снимет invite/closeCall.
  if (call?.invites.get(user.userId) === pending.from.id) {
    socket.emit('incoming_call', { from: pending.from, room: pending.room, groupId: call.groupId })
  }
}

// Звонки (голос). Сигналинг-реле; медиа — в TarnMedia-комнате dmcall:*
export function registerCallHandlers({ io, socket, user, displayName, on }: SocketContext) {
  on('call_list', async (_payload: unknown, ack?: unknown) => {
    if (typeof ack !== 'function') return
    socket.data.supportsPersistentCalls = true
    const calls = []
    for (const call of activeCalls.values()) {
      if (!call.groupId && !call.peers.has(user.userId)) continue
      if (!(await canJoinCall(call, user.userId))) continue
      if (activeCalls.get(call.room) !== call || call.participants.size === 0) continue
      calls.push({ room: call.room, groupId: call.groupId, peerId: call.peers.get(user.userId), participants: call.participants.size })
    }
    ;(ack as (value: unknown) => void)(calls)
  })

  const joinExistingCall = async (payload?: { room?: string }, ack?: unknown) => {
    const reply = (value: unknown) => { if (typeof ack === 'function') (ack as (value: unknown) => void)(value) }
    const call = payload?.room ? activeCalls.get(payload.room) : undefined
    if (!call || !(await canJoinCall(call, user.userId))) return reply({ ok: false, reason: 'unavailable' })
    const peerId = call.groupId
      ? Array.from(call.participants).find(id => id !== user.userId) ?? user.userId
      : call.peers.get(user.userId)
    const peer = peerId ? await prisma.user.findUnique({
      where: { id: peerId }, select: { id: true, username: true, displayName: true, avatarUrl: true },
    }) : null
    // Complete the previous SFU removal before admitting a fresh media session.
    await pendingDepartures.get(`${call.room}::${user.userId}`)
    if (!peer || !socket.connected || activeCalls.get(call.room) !== call || call.participants.size === 0) {
      return reply({ ok: false, reason: 'unavailable' })
    }
    if (Array.from(activeCalls.values()).some(c => c !== call && c.participants.has(user.userId))) {
      return reply({ ok: false, reason: 'already_in_call' })
    }
    ejectUserFromVoiceAndSpatial(io, user.userId, socket.id)
    if (removeFromVoice(socket.id)) broadcastVoiceState(io)
    for (const room of removeFromSpatial(socket.id)) {
      socket.leave(`spatialroom:${room}`)
      io.to(`spatialroom:${room}`).emit('spatial_left', { userId: user.userId })
    }
    clearCallInvite(call, user.userId)
    call.peers.set(user.userId, call.peers.get(user.userId) ?? peer.id)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)
    socket.join(`call:${call.room}`)
    grantAcceptedCallAccess(call.room, user.userId, user.sid)
    socket.to(`user:${user.userId}`).emit('call_answered_elsewhere', { room: call.room })
    socket.to(`call:${call.room}`).emit('call_accepted', { from: user.userId, room: call.room })
    notifyCallsChanged(io, call)
    reply({ ok: true, room: call.room, groupId: call.groupId, peer, waiting: call.participants.size === 1 })
  }
  on('call_join', joinExistingCall)

  // Вернуться в звонок после обрыва транспорта. Клиент знает, что разговор ещё
  // продолжается (у него открыт интерфейс звонка), а сервер к этому моменту мог
  // уже снять участие — истекло окно восстановления, и уборка отозвала грант на
  // медиа-комнату. Здесь участие и грант возвращаются, и клиент может продолжить.
  //
  // В отличие от call_join запрос НЕ вытесняет другие сокеты того же человека:
  // возврат после обрыва не должен выбивать звонок с другого устройства.
  const resumeCall = async (payload?: { room?: string }, ack?: unknown) => {
    const reply = (value: unknown) => { if (typeof ack === 'function') (ack as (value: unknown) => void)(value) }
    const room = payload?.room
    const call = room ? activeCalls.get(room) : undefined
    if (!call || !socket.connected || !(await canJoinCall(call, user.userId))) {
      return reply({ ok: false, reason: 'unavailable' })
    }
    if (Array.from(activeCalls.values()).some(c => c !== call && c.participants.has(user.userId))) {
      return reply({ ok: false, reason: 'already_in_call' })
    }
    // Повторный resume с уже восстановленного сокета — это потерянный ack или
    // несколько reconnect-путей клиента, а не новое состояние. Раньше каждый
    // такой запрос заново рассылал call_accepted и будил весь звонок.
    if (call.participants.has(user.userId) && call.sockets.has(socket.id)) {
      return reply({ ok: true, room: call.room })
    }
    // Выселение из медиа-комнаты должно завершиться до нового входа: иначе
    // удаление может выбить того, кто только что вернулся.
    await pendingDepartures.get(`${call.room}::${user.userId}`)
    if (activeCalls.get(call.room) !== call) return reply({ ok: false, reason: 'unavailable' })
    call.participants.add(user.userId)
    grantAcceptedCallAccess(call.room, user.userId, user.sid)
    // Старый сокет намеренно остаётся в call.sockets: когда он отомрёт по
    // таймауту, removeCallSocket увидит, что у пользователя есть ещё один сокет
    // в звонке, и не снимет участие с медиа-грантом.
    call.sockets.add(socket.id)
    void socket.join(`call:${call.room}`)
    // У собеседника звонок в этот момент ждёт вернувшегося: сообщаем, что он
    // снова на связи, иначе статус «ждём» остался бы висеть до конца разговора.
    socket.to(`call:${call.room}`).emit('call_accepted', { from: user.userId, room: call.room })
    notifyCallsChanged(io, call)
    console.info(JSON.stringify({ event: 'call_membership_resumed', userId: user.userId, socketId: socket.id, room: call.room }))
    reply({ ok: true, room: call.room })
  }
  on('call_resume', resumeCall)

  // Звонок всему групповому чату. В отличие от пары, комната создаётся СРАЗУ и
  // приглашения уходят всем участникам одновременно: кто взял трубку — тот и вошёл.
  // Иначе пришлось бы звонить первому и подтягивать остальных только после его ответа,
  // и отказ одного человека отменял бы звонок для всей группы.
  on('call_invite_group', async (p?: { groupId?: string }) => {
    const groupId = p?.groupId
    if (!groupId) return

    // Право звонить даёт САМО членство в группе, а не дружба: в групповом чате можно
    // оказаться с человеком, которого нет в друзьях. Блокировку при этом уважаем —
    // заблокированные друг для друга просто не получают приглашения.
    const members = await prisma.groupDmMember.findMany({
      where: { groupId },
      select: { userId: true }
    })
    if (!members.some((m) => m.userId === user.userId)) return
    const others = members.map((m) => m.userId).filter((id) => id !== user.userId)
    if (others.length === 0) return
    const blocked = await blockedAmong(user.userId, others)

    const room = groupRoom(groupId)

    // Уже в другом звонке — вторую комнату незаметно не открываем (как и в паре).
    const callersCall = Array.from(activeCalls.values()).find(
      (call) => call.participants.has(user.userId) && call.room !== room
    )
    if (callersCall) {
      socket.emit('call_unavailable', { groupId, reason: 'already_in_call' })
      return
    }

    let call = activeCalls.get(room)
    if (call && Array.from(call.participants).some(id => blocked.has(id))) {
      socket.emit('call_unavailable', { groupId, reason: 'blocked' })
      return
    }
    if (!call) {
      call = {
        room,
        participants: new Set<string>(),
        sockets: new Set<string>(),
        invites: new Map<string, string>(),
        inviteTimers: new Map<string, NodeJS.Timeout>(),
        peers: new Map(members.map(member => [member.userId, user.userId])),
        groupId,
      }
      activeCalls.set(room, call)
    }

    socket.join(`call:${room}`)
    if (call.invites.has(user.userId)) clearCallInvite(call, user.userId)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)
    grantAcceptedCallAccess(room, user.userId, user.sid)
    notifyCallsChanged(io, call)

    // Повторный звонок группе присоединяет к продолжающемуся разговору.
    // Отсутствие новых приглашений не означает, что эту комнату надо закрыть.
    if (call.participants.size > 1) {
      socket.emit('call_ringing', { room, groupId })
      io.to(`call:${room}`).emit('call_accepted', { from: user.userId, room })
      socket.to(`user:${user.userId}`).emit('call_answered_elsewhere', { room })
      return
    }

    const from: CallFrom = {
      id: user.userId,
      username: user.username,
      displayName,
      avatarUrl: socket.data.avatarUrl ?? null
    }

    let invited = 0
    for (const toUserId of others) {
      // Уже в этой же комнате или уже позван — второй раз не звоним.
      if (call.participants.has(toUserId) || call.invites.has(toUserId)) continue
      if (blocked.has(toUserId)) continue
      // Занят другим разговором — пропускаем его, но звонок остальным не отменяем.
      const busyElsewhere = Array.from(activeCalls.values()).some(
        (c) => c.room !== room && (c.participants.has(toUserId) || c.invites.has(toUserId))
      )
      if (busyElsewhere) {
        void recordMissedCall(user.userId, toUserId)
        continue
      }

      const connected = isConnected(toUserId)
      if (!connected && !(await hasPushTarget(toUserId))) {
        // Ни соединения, ни push: молча пропускаем, но след о пропущенном оставляем.
        void recordMissedCall(user.userId, toUserId)
        continue
      }

      call.invites.set(toUserId, user.userId)
      grantCallAccess(room, toUserId)
      const timer = scheduleInviteTimeout(io, call, toUserId, user.userId)
      if (!hasForeground(toUserId)) pendingCalls.set(toUserId, { from, room, timer })
      void sendPushToUser(
        toUserId,
        { title: 'Входящий звонок', body: `${displayName} звонит в групповом чате`, data: { type: 'call', fromUserId: user.userId, room } },
        'call'
      ).catch(() => {})
      if (connected) io.to(`user:${toUserId}`).emit('incoming_call', { from, room, groupId })
      invited++
    }

    if (invited === 0 && call.invites.size === 0) {
      if (legacyCallShouldEnd(io, call)) {
        closeCall(io, call, user.userId, false)
        socket.emit('call_unavailable', { groupId, reason: 'offline' })
      } else {
        socket.emit('call_ringing', { room, groupId })
        waitForParticipants(io, call, 'offline')
      }
      return
    }
    socket.emit('call_ringing', { room, groupId })
  })

  on('call_invite', async (p?: { toUserId?: string; room?: string }) => {
    const toUserId = p?.toUserId
    const existingRoom = p?.room
    if (!toUserId || toUserId === user.userId) return
    if (!(await canContact(user.userId, toUserId))) return // звать можно только своих друзей

    // Повторный вызов, пока наше приглашение ещё живо, — это второй гудок, а не
    // «уже в звонке»/«занят». Иначе потерянный или погашенный incoming_call превращался
    // в мгновенный «пропущенный» без единого звонка.
    const repeatRoom = existingRoom?.startsWith('dmcall:') ? existingRoom : dmRoom(user.userId, toUserId)
    const repeatCall = activeCalls.get(repeatRoom)
    if (repeatCall?.invites.get(toUserId) === user.userId) {
      const from: CallFrom = {
        id: user.userId,
        username: user.username,
        displayName,
        avatarUrl: socket.data.avatarUrl ?? null
      }
      const timer = scheduleInviteTimeout(io, repeatCall, toUserId, user.userId)
      if (!hasForeground(toUserId)) pendingCalls.set(toUserId, { from, room: repeatRoom, timer })
      void sendPushToUser(
        toUserId,
        { title: 'Входящий звонок', body: `${displayName} звонит вам`, data: { type: 'call', fromUserId: user.userId, room: repeatRoom } },
        'call'
      ).catch(() => {})
      io.to(`user:${toUserId}`).emit('incoming_call', { from, room: repeatRoom })
      socket.emit('call_ringing', { toUserId, room: repeatRoom })
      return
    }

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

    const continuing = activeCalls.get(room)
    if (!existingRoom && continuing?.peers.has(user.userId)) {
      await joinExistingCall({ room }, (result: { ok: boolean }) => {
        if (result.ok) {
          socket.emit('call_ringing', { room, toUserId })
          socket.emit('call_accepted', { room, from: user.userId })
        } else socket.emit('call_unavailable', { toUserId, reason: 'blocked' })
      })
      return
    }

    const targetBusy = Array.from(activeCalls.values()).some(
      (call) => call.participants.has(toUserId) || call.invites.has(toUserId)
    )
    if (targetBusy) {
      socket.emit('call_unavailable', { toUserId, reason: 'busy', ...(existingRoom ? { persistent: true, room: existingRoom } : {}) })
      // Занят другим разговором — сам вызов до него не дошёл, но узнать о нём он должен.
      void recordMissedCall(user.userId, toUserId)
      return
    }

    let call = activeCalls.get(room)
    if (!call) {
      call = {
        room,
        participants: new Set<string>(),
        sockets: new Set<string>(),
        invites: new Map<string, string>(),
        inviteTimers: new Map<string, NodeJS.Timeout>(),
        peers: new Map([[user.userId, toUserId], [toUserId, user.userId]]),
      }
      activeCalls.set(room, call)
    }

    call.peers.set(toUserId, call.peers.get(toUserId) ?? user.userId)
    call.invites.set(toUserId, user.userId)
    socket.join(`call:${room}`)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)

    grantAcceptedCallAccess(room, user.userId, user.sid)
    grantCallAccess(room, toUserId)
    notifyCallsChanged(io, call)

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

    // Куда стучаться: живое соединение и/или push. Это РАЗНЫЕ вопросы, и путать их нельзя.
    //
    // «Активно» (foreground) — не то же самое, что «может принять звонок». Клиент шлёт
    // foreground: false для любой невидимой вкладки, а фоновая вкладка браузера прекрасно
    // жива: она получит incoming_call и зазвонит, как только на неё посмотрят. Заморожен
    // бывает свёрнутый Android-WebView — ради него и остаются push и отложенный звонок.
    //
    // Раньше здесь стоял гейт по одному только foreground, и звонок между двумя вкладками
    // ОДНОГО браузера обрывался мгновенно: вкладка получателя скрыта, подписки на Web Push
    // у неё нет — сервер отвечал «недоступен», хотя сокет был живой.
    const connected = isConnected(toUserId)
    const foreground = hasForeground(toUserId)

    if (!connected && !(await hasPushTarget(toUserId))) {
      // Собеседник отвалился только что (офлайн-грейс присутствия ещё тикает):
      // скорее всего, это мигание сети, и клиент уже переподключается. Держим
      // приглашение: вернётся — deliverPendingCall досылает звонок, не вернётся —
      // обычный таймаут приглашения запишет пропущенный. Раньше в этом окне
      // писали «пропущенный» и говорили звонящему «не в сети» без единого гудка.
      if (recentlyDisconnected(toUserId)) {
        const timer = scheduleInviteTimeout(io, call, toUserId, user.userId)
        pendingCalls.set(toUserId, { from, room, timer })
        socket.emit('call_ringing', { toUserId, room })
        waitForParticipants(io, call, 'offline')
        return
      }
      // Без соединения и push сразу переходим к тихому ожиданию в комнате.
      clearCallInvite(call, toUserId)
      if (legacyCallShouldEnd(io, call)) {
        closeCall(io, call, user.userId, false)
        socket.emit('call_unavailable', { toUserId, reason: 'offline' })
      } else {
        socket.emit('call_ringing', { toUserId, room })
        waitForParticipants(io, call, 'offline')
      }
      // Разбудить было нечем — тем более важно оставить след: иначе о звонке
      // не узнает вообще никто, кроме звонившего.
      void recordMissedCall(user.userId, toUserId)
      return
    }

    const timer = scheduleInviteTimeout(io, call, toUserId, user.userId)
    // Приложение не на виду — придержим звонок: замороженный клиент событие мог не получить,
    // и мы доставим его при возвращении (deliverPendingCall). Живой вкладке дубль не помешает.
    if (!foreground) pendingCalls.set(toUserId, { from, room, timer })
    // Android получает системное уведомление и в активном состоянии; у веба и десктопа
    // FCM-токена нет, для них это отработает через Web Push или не сделает ничего.
    void pushCall()
    if (connected) io.to(`user:${toUserId}`).emit('incoming_call', { from, room })
    socket.emit('call_ringing', { toUserId, room })
  })

  // Сверка состояния после реконнекта. socket.io не досылает события, пропущенные за время
  // разрыва, а входящий звонок снимается на клиенте единственным call_canceled — потеряв его,
  // клиент звонил бы бесконечно. Отдаём только room и id звонящего: клиенту этого хватает,
  // чтобы отличить свой живой звонок от фантома, а тянуть профиль ради сверки незачем.
  on('call_sync', async (_p: unknown, ack?: unknown) => {
    if (typeof ack !== 'function') return
    let incoming: { room: string; fromUserId: string; from: CallFrom | null; groupId?: string } | null = null
    for (const call of activeCalls.values()) {
      const inviterId = call.invites.get(user.userId)
      if (!inviterId) continue
      // Карточка звонящего нужна клиенту, чтобы ВОССТАНОВИТЬ потерянный за время
      // разрыва входящий, а не только погасить фантом: socket.io не досылает события.
      const card = await prisma.user.findUnique({
        where: { id: inviterId },
        select: { id: true, username: true, displayName: true, avatarUrl: true },
      })
      const from: CallFrom | null = card
        ? { ...card, displayName: card.displayName ?? card.username }
        : null
      incoming = { room: call.room, fromUserId: inviterId, from, ...(call.groupId ? { groupId: call.groupId } : {}) }
      break
    }
    ;(ack as (state: { incoming: typeof incoming }) => void)({ incoming })
  })

  // Приём звонка ОТВЕЧАЕТ клиенту, и это не удобство, а часть починки дубля голоса.
  //
  // Клиент подключался к медиа-комнате сразу по нажатию «Принять», не дожидаясь
  // сервера. А грант на комнату выдан ПОЛЬЗОВАТЕЛЮ (callGrants) ещё при приглашении,
  // и `participantId` уникален на сессию, — поэтому второе устройство, которое всё
  // ещё звонило, получало токен и входило в SFU отдельным участником, даже когда
  // сервер его `call_accept` молча игнорировал (приглашение уже снято первым).
  // Со стороны собеседника это и есть тот самый продублированный голос.
  //
  // Теперь на каждый выход есть явный ответ, и клиент заходит в медиа только по «ok».
  // Старые клиенты ack не присылают — для них ничего не меняется.
  on('call_accept', async (p?: { toUserId?: string; room?: string }, ack?: unknown) => {
    const reply = (result: { ok: true } | { ok: false; reason: string }) => {
      if (typeof ack === 'function') (ack as (value: unknown) => void)(result)
    }
    const toUserId = p?.toUserId
    let room = p?.room
    if (!toUserId) return reply({ ok: false, reason: 'no_target' })
    if (!room) {
      room = dmRoom(user.userId, toUserId)
    }
    if (!room.startsWith('dmcall:')) return reply({ ok: false, reason: 'bad_room' })
    // В групповом чате звонить и отвечать можно и тому, кого нет в друзьях: право даёт
    // членство в группе (проверено при рассылке приглашений) плюс само наличие
    // приглашения ниже. Блокировку уважаем и здесь.
    const groupCall = room.startsWith('dmcall:gdm_')
    const allowed = groupCall
      ? !(await isBlocked(user.userId, toUserId))
      : await canContact(user.userId, toUserId)
    if (!allowed) return reply({ ok: false, reason: 'not_friends' })

    const call = activeCalls.get(room)
    // Повторный accept с того же сокета — это потерянный ack, а не второй вход:
    // клиент переспрашивает после таймаута, сервер уже принял его в участники.
    if (call && call.participants.has(user.userId) && call.sockets.has(socket.id)) {
      reply({ ok: true })
      return
    }
    // Приглашения уже нет — значит трубку взяли раньше (на другом устройстве) или
    // звонок отменили. Именно этот выход и ловит второе устройство.
    if (!call || call.invites.get(user.userId) !== toUserId) {
      return reply({ ok: false, reason: 'no_invite' })
    }
    if (!(await canJoinCall(call, user.userId))) return reply({ ok: false, reason: 'not_allowed' })
    if (!socket.connected || activeCalls.get(room) !== call || call.invites.get(user.userId) !== toUserId) {
      return reply({ ok: false, reason: 'no_invite' })
    }
    if (Array.from(activeCalls.values()).some(c => c !== call && c.participants.has(user.userId))) {
      return reply({ ok: false, reason: 'already_in_call' })
    }

    clearCallInvite(call, user.userId)
    grantAcceptedCallAccess(room, user.userId, user.sid)
    socket.join(`call:${room}`)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)

    // Остальные устройства этого же пользователя обязаны перестать звонить. Без этого
    // плашка входящего висит на них дальше и трубку можно взять второй раз — см.
    // claimCallSocket. Комната передаётся, чтобы устройство не погасило ДРУГОЙ входящий.
    socket.to(`user:${user.userId}`).emit('call_answered_elsewhere', { room })
    socket.to(`call:${room}`).emit('call_accepted', { from: user.userId, room })
    notifyCallsChanged(io, call)
    reply({ ok: true })
  })

  on('call_decline', async (p?: { toUserId?: string; room?: string }) => {
    const toUserId = p?.toUserId
    const room = p?.room || (toUserId ? dmRoom(user.userId, toUserId) : undefined)
    if (!toUserId || !room) return

    // Отказ НЕ проверяет дружбу и блок намеренно: право сбросить даёт само приглашение
    // (проверка ниже), а не отношения. Блокировка стирает дружбу мгновенно — заблокируй
    // звонящего, пока телефон звонит, и с проверкой отношений трубку стало бы не сбросить:
    // плашка входящего висела бы до таймаута у обоих.
    const call = activeCalls.get(room)
    if (!call || call.invites.get(user.userId) !== toUserId) return

    clearCallInvite(call, user.userId)
    const endLegacyCall = legacyCallShouldEnd(io, call)
    for (const id of io.sockets.adapter.rooms.get(`user:${toUserId}`) ?? []) {
      const target = io.sockets.sockets.get(id)
      // Legacy clients treat any decline as the end of their entire call.
      if (target && (target.data.supportsPersistentCalls === true || endLegacyCall)) {
        target.emit('call_declined', { from: user.userId, room, persistent: true })
      }
    }
    if (endLegacyCall) closeCall(io, call, user.userId, false)
    else waitForParticipants(io, call, 'declined')
  })

  on('call_cancel', async (p?: { toUserId?: string; room?: string }) => {
    const toUserId = p?.toUserId
    const room = p?.room || (toUserId ? dmRoom(user.userId, toUserId) : undefined)
    if (!toUserId || !room) return

    // Отмена, как и отказ, авторизуется состоянием звонка, а не отношениями:
    // отменить можно только свой же звонок, в котором ты участник с этого сокета.
    const call = activeCalls.get(room)
    if (!call || !call.participants.has(user.userId) || !call.sockets.has(socket.id)) return

    // Ответ мог прийти одновременно с локальной ошибкой медиа-подключения. В этом случае
    // cancel превращается в обычный выход инициатора из уже принятого звонка.
    socket.leave(`call:${call.room}`)
    handleParticipantLeft(io, socket, call, user.userId, user.username)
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
    handleParticipantLeft(io, socket, call, user.userId, user.username)
  })
}

// Прервать всё, что связывает этих двоих по звонкам: и активный разговор, и ещё
// звонящее приглашение. Зовётся из блокировки — «запретить звонки» обязано работать
// и в момент, когда звонок уже идёт, иначе блок вступает в силу только после того,
// как собеседник сам положит трубку.
export function endCallsBetween(io: Server, a: string, b: string): void {
  for (const call of Array.from(activeCalls.values())) {
    const bothIn = call.participants.has(a) && call.participants.has(b)
    const inviteAtoB = call.invites.get(b) === a
    const inviteBtoA = call.invites.get(a) === b

    if (inviteAtoB || inviteBtoA) {
      const inviteeId = inviteAtoB ? b : a
      const inviterId = inviteAtoB ? a : b
      clearCallInvite(call, inviteeId)
      io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
      if (call.participants.size <= 1 && call.invites.size === 0) {
        closeCall(io, call, inviterId, false)
        continue
      }
    }

    // Выводим из разговора того, кто заблокировал. Оставшиеся могут продолжать,
    // а повторный вход обязательно перепроверит актуальные блокировки.
    if (bothIn) {
      // A transport-disconnected participant cannot be reached by the live-socket
      // loop below. Remove any pending side now so it cannot resume into a blocked call.
      for (const [pendingSocketId, pending] of pendingCallReconnects) {
        if (pending.call !== call || pending.userId !== a) continue
        clearTimeout(pending.timer)
        pendingCallReconnects.delete(pendingSocketId)
        handleParticipantLeft(io, pending.socket, call, pending.userId, pending.username)
      }
      for (const socketId of Array.from(call.sockets)) {
        const socket = io.sockets.sockets.get(socketId)
        if (!socket || socket.data.user?.userId !== a) continue
        socket.leave(`call:${call.room}`)
        handleParticipantLeft(io, socket, call, a, socket.data.user?.username)
      }
    }
  }
}

// Личный звонок и голосовая комната делят один микрофон: быть в обоих сразу нельзя.
// При переходе в голосовую комнату снимаем именно наше участие в звонке. Остальные
// продолжают разговор или ждут возвращения; наш сокет больше не считается занятым.
export function endActiveCallsForSocket({ io, socket, user }: SocketContext) {
  for (const call of Array.from(activeCalls.values())) {
    if (!call.sockets.has(socket.id)) continue
    socket.leave(`call:${call.room}`)
    handleParticipantLeft(io, socket, call, user.userId, user.username)
  }
}

export function cleanupCallsOnDisconnect({ io, socket, user }: SocketContext, reason?: string) {
  for (const call of Array.from(activeCalls.values())) {
    if (!call.sockets.has(socket.id)) continue
    if (reason === 'ping timeout' || reason === 'transport close' || reason === 'transport error') {
      // Keep the SFU grant and participant until a same-session reconnect arrives or
      // the short transport recovery window expires.
      if (pendingCallReconnects.has(socket.id)) continue
      const timer = setTimeout(() => {
        const pending = pendingCallReconnects.get(socket.id)
        if (!pending || pending.call !== call) return
        pendingCallReconnects.delete(socket.id)
        if (activeCalls.get(call.room) !== call || !call.sockets.has(socket.id)) return
        console.info(JSON.stringify({ event: 'call_transport_recovery_expired', userId: user.userId, socketId: socket.id, room: call.room }))
        handleParticipantLeft(io, socket, call, user.userId, user.username)
      }, CALL_RECONNECT_GRACE_MS)
      timer.unref?.()
      pendingCallReconnects.set(socket.id, {
        io, call, socket, socketId: socket.id, userId: user.userId, username: user.username,
        token: socket.handshake.auth?.token,
        sid: user.sid, sessionVersion: user.sessionVersion,
        supportsPersistentCalls: socket.data.supportsPersistentCalls === true, timer,
      })
      console.info(JSON.stringify({ event: 'call_transport_interrupted', userId: user.userId, socketId: socket.id, room: call.room, reason, graceMs: CALL_RECONNECT_GRACE_MS }))
      continue
    }
    const sameUserSocketRemains = Array.from(call.sockets).some(id =>
      id !== socket.id && io.sockets.sockets.get(id)?.data.user?.userId === user.userId
    )
    const participantsAfterDisconnect = call.participants.size - (sameUserSocketRemains ? 0 : 1)
    const supportsPersistentAfterDisconnect = Array.from(call.sockets).some(id =>
      id !== socket.id && io.sockets.sockets.get(id)?.data.supportsPersistentCalls === true
    )
    console.info(JSON.stringify({
      event: 'call_socket_disconnect_cleanup',
      timestamp: new Date().toISOString(),
      userId: user.userId,
      socketId: socket.id,
      room: call.room,
      reason: reason ?? 'unknown',
      participantsBefore: call.participants.size,
      participantsAfterDisconnect: participantsAfterDisconnect,
      socketsBefore: call.sockets.size,
      invitesBefore: call.invites.size,
      sameUserSocketRemains,
      supportsPersistentCallsAfterDisconnect: supportsPersistentAfterDisconnect,
      willCloseCall: !sameUserSocketRemains && (participantsAfterDisconnect === 0 ||
        (participantsAfterDisconnect === 1 && !supportsPersistentAfterDisconnect)),
    }))
    handleParticipantLeft(io, socket, call, user.userId, user.username)
  }
}

// Тот же самый клиент вернулся: та же сессия (sid) и та же версия сессии.
// Приоритет у sid — это стабильный идентификатор устройства, который не меняется
// при продлении JWT. Токен сравнивается только у legacy-клиентов без sid: там
// другой строки, доказывающей «то же устройство», просто нет.
function sameCallSession(
  stored: { sid?: string; sessionVersion?: number; token?: unknown },
  socket: Socket,
  user: SocketUser
): boolean {
  if ((stored.sessionVersion ?? 0) !== (user.sessionVersion ?? 0)) return false
  if (stored.sid && user.sid) return stored.sid === user.sid
  if (stored.sid || user.sid) return false
  return typeof stored.token === 'string' && stored.token.length > 0 && stored.token === socket.handshake.auth?.token
}

// Called for an authenticated replacement socket. Only the exact device session can
// inherit the old socket's call membership; other devices continue to follow normal call_join rules.
export function resumeCallsAfterReconnect({ io, socket, user }: SocketContext): void {
  for (const pending of Array.from(pendingCallReconnects.values())) {
    if (pending.io !== io || pending.userId !== user.userId) continue
    const sameSession = sameCallSession(pending, socket, user)
    const anotherLiveSocket = Array.from(pending.call.sockets).some(id =>
      id !== pending.socketId && io.sockets.sockets.get(id)?.data.user?.userId === user.userId
    )
    if (!sameSession || anotherLiveSocket || activeCalls.get(pending.call.room) !== pending.call || !pending.call.sockets.has(pending.socketId)) continue
    clearTimeout(pending.timer)
    pendingCallReconnects.delete(pending.socketId)
    pending.call.sockets.delete(pending.socketId)
    pending.call.sockets.add(socket.id)
    socket.data.supportsPersistentCalls = pending.supportsPersistentCalls
    void socket.join(`call:${pending.call.room}`)
    console.info(JSON.stringify({ event: 'call_transport_recovered', userId: user.userId, oldSocketId: pending.socketId, socketId: socket.id, room: pending.call.room }))
  }

  // Клиент может вернуться РАНЬШЕ, чем сервер заметил обрыв. Смена сетевого
  // интерфейса рвёт транспорт на устройстве мгновенно, а сервер узнаёт об этом
  // только по своему ping-таймауту — через десятки секунд. Тогда старый сокет ещё
  // живой в реестре, участник ещё в звонке, но НОВЫЙ сокет среди сокетов звонка
  // отсутствует: у человека нет ни членства, ни доступа к медиа. А когда старый
  // сокет наконец отомрёт по таймауту, уборка выкинет из звонка того, кто на связи.
  //
  // Поэтому членство возвращает сам клиент (call_resume): только он знает, что
  // разговор ещё продолжается. Сервер со своей стороны узнать этого не может —
  // для него «переподключился тот же человек» и «открыли вторую вкладку» выглядят
  // одинаково, а разница между ними принципиальна: во втором случае выбивать
  // звонок из первой вкладки нельзя.
  //
  // Возвращено членство — не значит «участник ушёл»: старый сокет остаётся в
  // call.sockets, и когда он отомрёт по таймауту, removeCallSocket увидит, что
  // у пользователя есть ещё один сокет в звонке, и не снимет участие с грантом.
}

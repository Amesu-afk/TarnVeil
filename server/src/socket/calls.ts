import type { Server, Socket } from 'socket.io'
import { prisma } from '../lib/prisma'
import { canContact } from '../lib/friendship'
import { isBlocked, blockedAmong } from '../lib/blocks'
import { sendPushToUser, hasPushTarget } from '../lib/push'
import { recordMissedCall } from '../lib/missedCall'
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
  for (const timer of call.inviteTimers.values()) clearTimeout(timer)
  for (const inviteeId of call.invites.keys()) {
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
  if (call.participants.size <= 1) {
    closeCall(io, call, userId)
  } else {
    socket.to(`call:${call.room}`).emit('call_participant_left', { userId, room: call.room })
  }
  return true
}

function scheduleInviteTimeout(io: Server, call: CallState, inviteeId: string, inviterId: string): NodeJS.Timeout {
  const previous = call.inviteTimers.get(inviteeId)
  if (previous) clearTimeout(previous)
  const timer = setTimeout(() => {
    if (call.invites.get(inviteeId) !== inviterId) return
    clearCallInvite(call, inviteeId)
    io.to(`user:${inviterId}`).emit('call_unavailable', { toUserId: inviteeId, reason: 'timeout' })
    io.to(`user:${inviteeId}`).emit('call_canceled', { from: inviterId, room: call.room })
    void recordMissedCall(inviterId, inviteeId)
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

// Звонки (голос). Сигналинг-реле; медиа — в TarnMedia-комнате dmcall:*
export function registerCallHandlers({ io, socket, user, displayName, on }: SocketContext) {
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
        inviteTimers: new Map<string, NodeJS.Timeout>()
      }
      activeCalls.set(room, call)
    }

    socket.join(`call:${room}`)
    if (call.invites.has(user.userId)) clearCallInvite(call, user.userId)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)
    grantCallAccess(room, user.userId)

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
      // Позвать оказалось некого — комнату не оставляем висеть.
      closeCall(io, call, user.userId, false)
      socket.emit('call_unavailable', { groupId, reason: 'offline' })
      return
    }
    socket.emit('call_ringing', { room, groupId })
  })

  on('call_invite', async (p?: { toUserId?: string; room?: string }) => {
    const toUserId = p?.toUserId
    const existingRoom = p?.room
    if (!toUserId || toUserId === user.userId) return
    if (!(await canContact(user.userId, toUserId))) return // звать можно только своих друзей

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
        inviteTimers: new Map<string, NodeJS.Timeout>()
      }
      activeCalls.set(room, call)
    }

    call.invites.set(toUserId, user.userId)
    socket.join(`call:${room}`)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)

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
      // Ни соединения, ни устройства с push: честнее сказать «недоступен» сразу,
      // чем держать звонящего на гудках все 45 секунд.
      clearCallInvite(call, toUserId)
      closeCall(io, call, user.userId, false)
      socket.emit('call_unavailable', { toUserId, reason: 'offline' })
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
  on('call_sync', (_p: unknown, ack?: unknown) => {
    if (typeof ack !== 'function') return
    let incoming: { room: string; fromUserId: string } | null = null
    for (const call of activeCalls.values()) {
      const inviterId = call.invites.get(user.userId)
      if (!inviterId) continue
      incoming = { room: call.room, fromUserId: inviterId }
      break
    }
    ;(ack as (state: { incoming: { room: string; fromUserId: string } | null }) => void)({ incoming })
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
    // Приглашения уже нет — значит трубку взяли раньше (на другом устройстве) или
    // звонок отменили. Именно этот выход и ловит второе устройство.
    if (!call || call.invites.get(user.userId) !== toUserId) {
      return reply({ ok: false, reason: 'no_invite' })
    }

    clearCallInvite(call, user.userId)
    grantCallAccess(room, user.userId)
    socket.join(`call:${room}`)
    call.participants.add(user.userId)
    claimCallSocket(io, socket, call, user.userId)

    // Остальные устройства этого же пользователя обязаны перестать звонить. Без этого
    // плашка входящего висит на них дальше и трубку можно взять второй раз — см.
    // claimCallSocket. Комната передаётся, чтобы устройство не погасило ДРУГОЙ входящий.
    socket.to(`user:${user.userId}`).emit('call_answered_elsewhere', { room })
    socket.to(`call:${room}`).emit('call_accepted', { from: user.userId, room })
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
    io.to(`user:${toUserId}`).emit('call_declined', { from: user.userId, room })
    if (call.participants.size <= 1 && call.invites.size === 0) closeCall(io, call, user.userId, false)
  })

  on('call_cancel', async (p?: { toUserId?: string; room?: string }) => {
    const toUserId = p?.toUserId
    const room = p?.room || (toUserId ? dmRoom(user.userId, toUserId) : undefined)
    if (!toUserId || !room) return

    // Отмена, как и отказ, авторизуется состоянием звонка, а не отношениями:
    // отменить можно только свой же звонок, в котором ты участник с этого сокета.
    const call = activeCalls.get(room)
    if (!call || !call.participants.has(user.userId) || !call.sockets.has(socket.id)) return

    if (call.invites.get(toUserId) === user.userId) {
      clearCallInvite(call, toUserId)
      io.to(`user:${toUserId}`).emit('call_canceled', { from: user.userId, room })
      void recordMissedCall(user.userId, toUserId)
      if (call.participants.size <= 1 && call.invites.size === 0) closeCall(io, call, user.userId, false)
      return
    }

    // Ответ мог прийти одновременно с локальной ошибкой медиа-подключения. В этом случае
    // cancel превращается в обычный выход инициатора из уже принятого звонка.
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

    // Выводим из разговора того, кто заблокировал: в разговоре вдвоём это закроет
    // звонок целиком (общий хвост handleParticipantLeft увидит, что остался один),
    // а в групповом остальных участников чужая блокировка не касается.
    if (bothIn) {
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
// Новый клиент завершает звонок сам, но подстраховка нужна на сервере — установленные
// сборки этого шага не знают, а «повисший» звонок держит собеседника в мёртвой комнате
// и делает нас «занятыми» (call_unavailable: busy) для всех остальных.
export function endActiveCallsForSocket({ io, socket, user }: SocketContext) {
  for (const call of Array.from(activeCalls.values())) {
    if (!call.sockets.has(socket.id)) continue
    socket.leave(`call:${call.room}`)
    handleParticipantLeft(io, socket, call, user.userId, user.username)
  }
}

export function cleanupCallsOnDisconnect({ io, socket, user }: SocketContext) {
  for (const call of Array.from(activeCalls.values())) {
    if (!call.sockets.has(socket.id)) continue
    handleParticipantLeft(io, socket, call, user.userId, user.username)
  }
}

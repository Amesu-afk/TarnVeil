import type { Server } from 'socket.io'
import { prisma } from '../lib/prisma'
import { verifyToken } from '../lib/auth'
import { setIO, setRealtimeVoiceHandlers } from '../lib/realtime'
import { banActive } from '../lib/ban'
import type { RegisterEvent, SocketContext, SocketUser } from './context'
import {
  enterPresence,
  leavePresence,
  registerPresenceHandlers,
  startPresenceReporting
} from './presence'
import {
  broadcastVoiceState,
  closeVoiceChannelState,
  ejectUserFromServerVoice,
  removeFromSpatial,
  removeFromVoice,
  sendVoiceStateToSocket
} from './mediaRooms'
import { registerVoiceHandlers } from './voice'
import { registerSpatialHandlers } from './spatial'
import { cleanupCallsOnDisconnect, deliverPendingCall, registerCallHandlers } from './calls'
import { registerDirectMessageHandlers } from './directMessages'
import { registerGroupDmHandlers } from './groupDirectMessages'

// Сборка сокет-слоя: аутентификация, общая обвязка соединения и раздача событий
// по доменным модулям. Сама логика событий живёт в них, здесь только проводка.
export function setupSocket(io: Server) {
  setIO(io) // дать REST-роутам возможность слать события через сокет (друзья/личка)
  startPresenceReporting(io)

  setRealtimeVoiceHandlers({
    ejectUser: (userId, serverId, channelIds) => ejectUserFromServerVoice(io, userId, serverId, channelIds),
    closeChannel: (channelId) => closeVoiceChannelState(io, channelId)
  })

  // Аутентификация сокета: клиент передаёт JWT в handshake.auth.token.
  // Заодно достаём ник для отображения из БД (в токене его нет).
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined
    const user = token ? verifyToken(token) : null
    if (!user) return next(new Error('unauthorized'))
    const db = await prisma.user.findUnique({
      where: { id: user.userId },
      select: {
        displayName: true,
        avatarUrl: true,
        statusText: true,
        isGlobalAdmin: true,
        bannedAt: true,
        bannedUntil: true,
        sessionVersion: true,
        mustChangePassword: true
      }
    })
    if (!db) return next(new Error('unauthorized'))
    // Бан проверяем раньше sessionVersion — бан тоже увеличивает версию (admin.ts),
    // иначе забаненный всегда получал бы неспецифичный unauthorized вместо banned.
    // Забаненный не подключается к реальному времени (чат/голос/звонки)
    if (banActive(db)) return next(new Error('banned'))
    // Токен отозван (бан уже отловлен выше; тут — смена пароля после выпуска токена)
    if ((user.sessionVersion ?? 0) !== db.sessionVersion) return next(new Error('unauthorized'))
    if (db.mustChangePassword) return next(new Error('password_change_required'))
    // Сессию этого устройства могли завершить из настроек на другом устройстве.
    // Токены без sid выпущены до появления сессий — их пропускаем как раньше.
    if (user.sid) {
      const session = await prisma.session.findUnique({ where: { id: user.sid }, select: { userId: true } })
      if (!session || session.userId !== user.userId) return next(new Error('unauthorized'))
    }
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
    const on: RegisterEvent = (event, handler) => {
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

    const ctx: SocketContext = { io, socket, user, displayName, on }

    // Персональная комната — для личных событий (личка, заявки в друзья)
    socket.join(`user:${user.userId}`)
    // Комнаты сообществ — для событий сообщества (активность обсуждений, наказания,
    // изменения структуры), которые рассылает emitToServer
    prisma.membership
      .findMany({ where: { userId: user.userId }, select: { serverId: true } })
      .then((ms) => ms.forEach((m) => socket.join(`server:${m.serverId}`)))
      .catch(() => {})

    enterPresence(ctx)
    // Возврат приложения из фона досылает звонок, пришедший push-ом, пока оно было свёрнуто.
    registerPresenceHandlers(ctx, { onResume: () => deliverPendingCall(ctx) })
    sendVoiceStateToSocket(socket).catch(() => {})

    console.log(`🔌 ${user.username} подключился (${socket.id})`)

    // Если на нас «висит» звонок (звонили push-ом, пока приложение было закрыто) —
    // доставляем входящий звонок сейчас, когда соединение установлено.
    deliverPendingCall(ctx)

    registerDirectMessageHandlers(ctx)
    registerGroupDmHandlers(ctx)
    registerCallHandlers(ctx)
    registerVoiceHandlers(ctx)
    registerSpatialHandlers(ctx)

    on('disconnect', () => {
      leavePresence(ctx)

      if (removeFromVoice(socket.id)) broadcastVoiceState(io)
      for (const r of removeFromSpatial(socket.id)) {
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }
      cleanupCallsOnDisconnect(ctx)

      console.log(`❌ ${user.username} отключился`)
    })
  })
}

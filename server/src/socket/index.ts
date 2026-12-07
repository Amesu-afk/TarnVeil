import type { Server, Socket } from 'socket.io'
import { prisma } from '../lib/prisma'
import { verifyToken } from '../lib/auth'
import { setIO, setRealtimeCallHandler, setRealtimeVoiceHandlers } from '../lib/realtime'
import { banActive } from '../lib/ban'
import type { RegisterEvent, SocketContext, SocketUser } from './context'
import { HEAVY_READ_EVENTS, RATE_LIMITED_EVENTS } from './eventPolicy'
import { takeWriteToken } from './writeRateLimit'
import { takeHeavyReadToken } from './heavyReadRateLimit'
import { takeHandshakeToken } from './handshakeRateLimit'
import { blockedIdsFor } from '../lib/blocks'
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
import { cleanupCallsOnDisconnect, deliverPendingCall, endCallsBetween, registerCallHandlers, resumeCallsAfterReconnect } from './calls'
import { holdSpatialForReconnect, holdVoiceForReconnect, resumeSpatialAfterReconnect, resumeVoiceAfterReconnect } from './voiceRecovery'
import { registerDirectMessageHandlers } from './directMessages'
import { registerGroupDmHandlers } from './groupDirectMessages'

// Отказ в подключении с причиной, понятной клиенту (её текст разбирает lib/socket.ts:
// 'banned' и 'password_change_required' он показывает отдельными экранами). Всё
// остальное, что вылетит из проверки, — это уже сбой, а не отказ.
class SocketAuthError extends Error {}

// IP для ведра рукопожатий. За Caddy remote-адрес — loopback, реальный клиент
// приходит в X-Forwarded-For; доверяем заголовку только от loopback, иначе
// подделанный XFF давал бы бесконечный запас попыток.
function handshakeClientIp(socket: Socket): string {
  const remote = socket.handshake.address || 'unknown'
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  if (!loopback) return remote
  const forwarded = socket.handshake.headers['x-forwarded-for']
  // Правый адрес, а не левый: клиент может прислать свой XFF, и прокси дописывает
  // реальный адрес в конец. Левый элемент контролирует сам клиент.
  const chain = (Array.isArray(forwarded) ? forwarded.join(',') : forwarded ?? '').split(',')
  const last = chain.map((part) => part.trim()).filter(Boolean).at(-1)
  return last || remote
}

// Потолок сокетов на аккаунт: один валидный токен не должен открывать
// неограниченное число соединений (анти-флуд и часть лимитов считаются на сокет).
// При новом подключении самые старые вытесняются.
const MAX_SOCKETS_PER_USER = 5
const userSockets = new Map<string, string[]>()

// Проверка JWT и состояния учётной записи для нового соединения. Вынесена из io.use,
// чтобы сам обработчик остался синхронным: io.use ждёт void, и async-функция отдавала
// бы ему промис, отклонение которого никто не обрабатывает. Так и было — сбой БД
// посреди проверки означал, что next() не позовут ВООБЩЕ: клиент висел бы на
// подключении без ошибки и без соединения, а сам reject уходил бы в unhandledRejection
// и ронял процесс. Для обработчиков событий такая защита давно стоит (см. `on` ниже),
// а вход в систему оставался без неё.
async function authenticateSocket(socket: Socket): Promise<void> {
  const token = socket.handshake.auth?.token as string | undefined
  const user = token ? verifyToken(token) : null
  if (!user) throw new SocketAuthError('unauthorized')
  const [db, friendRows, blockedIds] = await Promise.all([prisma.user.findUnique({
    where: { id: user.userId },
    select: {
      displayName: true,
      avatarUrl: true,
      statusText: true,
      isGlobalAdmin: true,
      bannedAt: true,
      bannedUntil: true,
      sessionVersion: true,
      mustChangePassword: true,
      // Список сообществ нужен сразу после подключения. Раньше он читался
      // отдельным промисом уже ПОСЛЕ регистрации обработчиков: событие клиента,
      // пришедшее в это окно, не видело комнат server:<id>. Теперь комнаты
      // заполняются синхронно из уже полученного ответа.
      memberships: { select: { serverId: true } }
    }
  }), prisma.friendship.findMany({
    // Аудитория presence: друзья и общие сообщества. Блокировки нужны, чтобы
    // заблокированные не видели друг друга ни в снимке, ни в дельтах.
    where: { status: 'accepted', OR: [{ requesterId: user.userId }, { addresseeId: user.userId }] },
    select: { requesterId: true, addresseeId: true }
  }), blockedIdsFor(user.userId)])
  if (!db) throw new SocketAuthError('unauthorized')
  // Бан проверяем раньше sessionVersion — бан тоже увеличивает версию (admin.ts),
  // иначе забаненный всегда получал бы неспецифичный unauthorized вместо banned.
  // Забаненный не подключается к реальному времени (чат/голос/звонки)
  if (banActive(db)) throw new SocketAuthError('banned')
  // Токен отозван (бан уже отловлен выше; тут — смена пароля после выпуска токена)
  if ((user.sessionVersion ?? 0) !== db.sessionVersion) throw new SocketAuthError('unauthorized')
  if (db.mustChangePassword) throw new SocketAuthError('password_change_required')
  // Сессию этого устройства могли завершить из настроек на другом устройстве.
  // Токены без sid выпущены до появления сессий — их пропускаем как раньше.
  if (user.sid) {
    const session = await prisma.session.findUnique({ where: { id: user.sid }, select: { userId: true } })
    if (!session || session.userId !== user.userId) throw new SocketAuthError('unauthorized')
  }
  socket.data.user = { ...user, isGlobalAdmin: db.isGlobalAdmin } satisfies SocketUser
  socket.data.serverIds = db.memberships.map((membership) => membership.serverId)
  socket.data.friendIds = friendRows.map((row) => row.requesterId === user.userId ? row.addresseeId : row.requesterId)
  socket.data.blockedIds = blockedIds
  socket.data.displayName = db?.displayName || user.username
  socket.data.avatarUrl = db?.avatarUrl ?? null
  socket.data.statusText = db?.statusText ?? null
  // У токена есть срок (auth.ts), а сокет иначе жил бы вечно и с протухшим токеном.
  // По истечении рвём соединение — клиент перепроверит сессию через /auth/me (lib/socket.ts):
  // если токен тем временем продлили, он переподключится с новым, иначе уйдёт на вход.
  if (user.exp) disconnectAtExpiry(socket, user.exp * 1000)
}

// setTimeout не умеет ждать дольше ~24.8 дней (2^31 мс), а токен живёт дольше — длинный
// срок проходим цепочкой таймеров, каждый не длиннее предела.
const MAX_TIMEOUT_MS = 0x7fffffff
function disconnectAtExpiry(socket: Socket, expiresAtMs: number): void {
  let timer: NodeJS.Timeout | undefined
  const wait = () => {
    const left = expiresAtMs - Date.now()
    if (left <= 0) {
      socket.disconnect(true)
      return
    }
    timer = setTimeout(wait, Math.min(left, MAX_TIMEOUT_MS))
  }
  wait()
  socket.on('disconnect', () => clearTimeout(timer))
}

// Сборка сокет-слоя: аутентификация, общая обвязка соединения и раздача событий
// по доменным модулям. Сама логика событий живёт в них, здесь только проводка.
export function setupSocket(io: Server) {
  setIO(io) // дать REST-роутам возможность слать события через сокет (друзья/личка)
  startPresenceReporting(io)

  setRealtimeVoiceHandlers({
    ejectUser: (userId, serverId, channelIds, reason) => ejectUserFromServerVoice(io, userId, serverId, channelIds, reason),
    closeChannel: (channelId) => closeVoiceChannelState(io, channelId)
  })
  setRealtimeCallHandler((a, b) => endCallsBetween(io, a, b))

  // Аутентификация сокета: клиент передаёт JWT в handshake.auth.token.
  // Заодно достаём ник для отображения из БД (в токене его нет).
  io.use((socket, next) => {
    // Сначала дешёвое ведро на IP, потом JWT и БД: неудачные рукопожатия не
    // должны превращаться в бесплатный генератор запросов к базе. В тестах
    // ведро общее на процесс и ловило бы чужие подключения — там его роль
    // проверяет отдельный unit-тест.
    if (process.env.NODE_ENV !== 'test') {
      const allowance = takeHandshakeToken(handshakeClientIp(socket))
      if (!allowance.allowed) {
        next(new Error('rate_limited'))
        return
      }
    }
    authenticateSocket(socket).then(
      () => next(),
      (e: unknown) => {
        // Ожидаемый отказ несёт причину, понятную клиенту. Всё прочее — сбой (чаще
        // всего БД): в лог, а наружу нейтральное unauthorized, чтобы не подсказывать
        // подключающемуся, что именно у нас сломалось.
        if (e instanceof SocketAuthError) return next(new Error(e.message))
        console.error('socket auth:', e)
        next(new Error('unauthorized'))
      }
    )
  })

  io.on('connection', (socket) => {
    const user = socket.data.user as SocketUser
    const displayName = (socket.data.displayName as string) || user.username

    const sockets = userSockets.get(user.userId) ?? []
    sockets.push(socket.id)
    while (sockets.length > MAX_SOCKETS_PER_USER) {
      const oldest = sockets.shift()
      if (oldest) io.sockets.sockets.get(oldest)?.disconnect(true)
    }
    userSockets.set(user.userId, sockets)
    socket.on('disconnect', () => {
      const list = userSockets.get(user.userId)
      if (!list) return
      const at = list.indexOf(socket.id)
      if (at !== -1) list.splice(at, 1)
      if (list.length === 0) userSockets.delete(user.userId)
    })

    // Безопасная регистрация обработчиков:
    // 1) кривой payload (событие без данных → деструктуризация undefined) или ошибка в БД
    //    не должны ронять процесс — по умолчанию исключение в обработчике socket.io уходит
    //    в uncaughtException; ловим и синхронные ошибки, и отклонённые промисы;
    // 2) анти-флуд: не больше EV_LIMIT событий в секунду на сокет (кроме disconnect — его
    //    обработчик чистит presence/voice, терять его нельзя). Это грубый потолок против
    //    бессмысленного шторма; события, которые ПИШУТ, ограничены отдельно и жёстче —
    //    на пользователя, а не на сокет (writeRateLimit.ts, разбор — в eventPolicy.ts).
    const EV_LIMIT = 50
    let evCount = 0
    let evWindow = Date.now()
    let evLimitNotified = false
    const on: RegisterEvent = <Args extends unknown[]>(event: string, handler: (...args: Args) => unknown) => {
      socket.on(event, (...args: Args) => {
        if (event !== 'disconnect') {
          const now = Date.now()
          if (now - evWindow >= 1000) {
            evWindow = now
            evCount = 0
            evLimitNotified = false
          }
          if (++evCount > EV_LIMIT) {
            // Молча выброшенное событие выглядит как зависший клиент: отправка
            // ждёт ack, индикатор печати не гаснет, звонок не отвечает. Отвечаем
            // адресно, а остальные (без ack) один раз предупреждаем за окно.
            const ack = args[args.length - 1]
            if (typeof ack === 'function') {
              ;(ack as (result: { ok: false; error: string }) => void)({
                ok: false,
                error: 'Слишком много событий подряд. Подождите секунду и повторите'
              })
            } else if (!evLimitNotified) {
              evLimitNotified = true
              socket.emit('rate_limited', { reason: 'events', retryAfterSec: 1 })
            }
            return
          }
        }
        if (RATE_LIMITED_EVENTS.has(event)) {
          const allowance = takeWriteToken(user.userId)
          if (!allowance.allowed) {
            // Отказ обязан быть СЛЫШНЫМ. Молча отброшенная отправка не исчезает для
            // человека: клиент ждёт подтверждения 15 секунд и потом говорит «сервер не
            // подтвердил отправку» — то есть валит на связь то, что сделали мы, да ещё
            // и заставляет ждать. Отвечаем сразу и по существу.
            const ack = args[args.length - 1]
            if (typeof ack === 'function') {
              const seconds = Math.max(1, Math.ceil(allowance.retryAfterMs / 1000))
              ;(ack as (result: { ok: false; error: string }) => void)({
                ok: false,
                error: `Слишком часто. Подождите ${seconds} с и попробуйте снова`
              })
            }
            return
          }
        }
        if (HEAVY_READ_EVENTS.has(event) && !takeHeavyReadToken(event, user.userId)) {
          // События без ack (typing) отбрасываем молча — индикатор просто не
          // обновится. У call_list ack есть, и молчание выглядело бы как зависший клиент.
          const ack = args[args.length - 1]
          if (typeof ack === 'function') {
            ;(ack as (result: { ok: false; error: string }) => void)({
              ok: false,
              error: 'Слишком часто. Подождите секунду и повторите'
            })
          }
          return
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

    // Restore only the authenticated session's briefly interrupted call transport.
    resumeCallsAfterReconnect(ctx)
    // То же для голосового канала: членство и медиа-разрешение переезжают на новый
    // сокет до того, как клиент успеет повторить voice_join. Асинхронно (сверка прав
    // из БД внутри); сбой не должен ронять подключение.
    void resumeVoiceAfterReconnect(ctx).catch((e) => console.error('voice resume:', e))
    // Та же логика для spatial: запись участника и позиция переезжают на новый
    // сокет, чтобы смена сети не выбрасывала из пространственной комнаты.
    void resumeSpatialAfterReconnect(ctx).catch((e) => console.error('spatial resume:', e))

    // Персональная комната — для личных событий (личка, заявки в друзья)
    socket.join(`user:${user.userId}`)
    // Комнаты сообществ — для событий сообщества (активность обсуждений, наказания,
    // изменения структуры), которые рассылает emitToServer. Состав уже прочитан
    // при аутентификации (authenticateSocket), поэтому входим синхронно: ни одного
    // события клиента не теряется в окне «сокет есть, комнат ещё нет».
    const serverIds = (socket.data.serverIds as string[] | undefined) ?? []
    serverIds.forEach((serverId) => void socket.join(`server:${serverId}`))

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

    on('disconnect', (reason: string) => {
      console.info(JSON.stringify({
        event: 'socket_disconnect',
        timestamp: new Date().toISOString(),
        userId: user.userId,
        socketId: socket.id,
        reason,
        transport: socket.conn.transport.name,
      }))
      leavePresence(ctx)

      // Обрыв транспорта (ping timeout / close / error) — это не выход из
      // голосовой комнаты: членство и медиа-разрешение живут ещё
      // VOICE_RECONNECT_GRACE_MS, чтобы та же сессия успела вернуться. Явный
      // выход и выброс сервером по-прежнему убирают сокет сразу.
      if (!holdVoiceForReconnect(ctx, reason) && removeFromVoice(socket.id)) broadcastVoiceState(io)
      const heldSpatial = holdSpatialForReconnect(ctx, reason)
      if (!heldSpatial) {
        for (const r of removeFromSpatial(socket.id)) {
          io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
        }
      }
      cleanupCallsOnDisconnect(ctx, reason)

      console.log(`❌ ${user.username} отключился`)
    })
  })
}

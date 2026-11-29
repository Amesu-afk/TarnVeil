import type { Server } from 'socket.io'

// Маленький мост, чтобы обычные HTTP-роуты могли слать события через сокет,
// не таская с собой инстанс io. setupSocket кладёт сюда io при старте.
let io: Server | null = null
let ejectServerVoice: ((userId: string, serverId: string, channelIds: string[], reason?: 'kicked' | 'role_changed' | 'muted') => void) | null = null
let closeChannelVoice: ((channelId: string) => void) | null = null
let callEnder: ((a: string, b: string) => void) | null = null

export function setIO(server: Server) {
  io = server
}

export function setRealtimeVoiceHandlers(handlers: {
  ejectUser: (userId: string, serverId: string, channelIds: string[], reason?: 'kicked' | 'role_changed' | 'muted') => void
  closeChannel: (channelId: string) => void
}) {
  ejectServerVoice = handlers.ejectUser
  closeChannelVoice = handlers.closeChannel
}

// Прервать звонки между двумя пользователями. Обработчик живёт в socket/calls.ts
// (там состояние звонков), а зовёт его обычный HTTP-роут блокировки.
export function setRealtimeCallHandler(fn: (a: string, b: string) => void) {
  callEnder = fn
}

export function endCallsBetween(a: string, b: string) {
  callEnder?.(a, b)
}

// Счётчики «кто сейчас на связи» для админ-дашборда. Провайдера кладёт setupSocket:
// foreground — людей с открытым приложением, connected — уникальных пользователей
// с живым сокетом (включая фон), sockets — всего соединений (вкладки/устройства).
export interface PresenceStats {
  foreground: number
  connected: number
  sockets: number
}
let presenceStatsProvider: (() => PresenceStats) | null = null

export function setPresenceStatsProvider(fn: () => PresenceStats) {
  presenceStatsProvider = fn
}

export function getPresenceStats(): PresenceStats {
  return presenceStatsProvider?.() ?? { foreground: 0, connected: 0, sockets: 0 }
}

// Отправить событие конкретному пользователю (во все его вкладки/устройства).
// Работает за счёт персональной комнаты `user:<id>`, куда сокет входит при подключении.
export function emitToUser(userId: string, event: string, payload: unknown) {
  io?.to(`user:${userId}`).emit(event, payload)
}

// Отправить событие всем участникам сервера (комната `server:<id>`, куда сокеты
// входят при подключении по своим членствам). Нужно HTTP-роутам (напр. форуму),
// чтобы уведомлять об активности тех, кто сейчас не на странице.
export function emitToServer(serverId: string, event: string, payload: unknown) {
  io?.to(`server:${serverId}`).emit(event, payload)
}

// Отправить событие вообще всем подключённым (напр. новое системное объявление).
export function emitToAll(event: string, payload: unknown) {
  io?.emit(event, payload)
}

// Принудительно отключить все активные сокеты пользователя (все вкладки/устройства).
// Нужно при бане — чтобы заблокированный сразу вылетел из реального времени, а не дожил
// сессию на старом подключении. Реконнект он не сможет — io.use отвергнет (см. socket/index.ts).
export function disconnectUser(userId: string) {
  io?.in(`user:${userId}`).disconnectSockets(true)
}

// Отключить только сокеты с ОТОЗВАННОЙ сессией (sessionVersion в их токене отстал от БД).
// Нужно при смене пароля: в отличие от disconnectUser не трогает свежие подключения —
// устройство, сменившее пароль, могло уже переподключиться с новым токеном, его рвать нельзя.
export function disconnectUserStaleSockets(userId: string, currentSessionVersion: number) {
  if (!io) return
  for (const s of io.of('/').sockets.values()) {
    const u = s.data?.user as { userId?: string; sessionVersion?: number } | undefined
    if (u?.userId === userId && (u.sessionVersion ?? 0) !== currentSessionVersion) s.disconnect(true)
  }
}

// Отключить сокеты одной сессии (устройства) — «Выйти на этом устройстве» в настройках.
// Строку Session к этому моменту уже удалили, поэтому переподключиться сокет не сможет:
// io.use сверяет sid из токена с БД (см. socket/index.ts).
export function disconnectSessionSockets(sessionId: string) {
  if (!io) return
  for (const s of io.of('/').sockets.values()) {
    const u = s.data?.user as { sid?: string } | undefined
    if (u?.sid === sessionId) s.disconnect(true)
  }
}

// Ввести уже открытые сокеты пользователя в комнату сообщества — зеркало ejectUserFromServer
// ниже. Сокет входит в `server:<id>` по своим членствам только при подключении, поэтому без
// этого вступивший (или создавший сообщество) до переподключения не получал ничего из
// emitToServer: ни активности обсуждений, ни смены структуры, ни мьютов. Звать ПОСЛЕ записи
// членства в БД — тогда сокет, подключающийся прямо сейчас, подхватит его сам.
export function joinUserToServer(userId: string, serverId: string) {
  io?.in(`user:${userId}`).socketsJoin(`server:${serverId}`)
}

// Выгнать пользователя из комнат сокета сервера и его каналов (при кике, бане или выходе).
export function ejectUserFromServer(userId: string, serverId: string, channelIds: string[]) {
  const rooms = [`server:${serverId}`, ...channelIds.map((id) => `channel:${id}`)]
  io?.to(`user:${userId}`).emit('server_access_revoked', { serverId })
  ejectServerVoice?.(userId, serverId, channelIds, 'kicked')
  io?.in(`user:${userId}`).socketsLeave(rooms)
}

// Понижение роли не отзывает доступ к серверу целиком: выселяем только из
// голосовых каналов, ставших приватными для участника, не трогая server-room.
export function ejectUserFromServerVoice(
  userId: string,
  serverId: string,
  channelIds: string[],
  reason: 'kicked' | 'role_changed' | 'muted' = 'kicked'
) {
  ejectServerVoice?.(userId, serverId, channelIds, reason)
}

export function closeVoiceChannel(channelId: string) {
  closeChannelVoice?.(channelId)
}

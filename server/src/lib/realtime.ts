import type { Server } from 'socket.io'

// Маленький мост, чтобы обычные HTTP-роуты могли слать события через сокет,
// не таская с собой инстанс io. setupSocket кладёт сюда io при старте.
let io: Server | null = null

export function setIO(server: Server) {
  io = server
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

// Принудительно отключить все активные сокеты пользователя (все вкладки/устройства).
// Нужно при бане — чтобы заблокированный сразу вылетел из реального времени, а не дожил
// сессию на старом подключении. Реконнект он не сможет — io.use отвергнет (см. socket.ts).
export function disconnectUser(userId: string) {
  io?.in(`user:${userId}`).disconnectSockets(true)
}

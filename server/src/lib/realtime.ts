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

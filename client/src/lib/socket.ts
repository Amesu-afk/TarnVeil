import { io, type Socket } from 'socket.io-client'

// В разработке — локальный сервер; в собранной версии — тот же адрес,
// откуда открыта страница (адрес туннеля/хостинга).
const SERVER_URL = import.meta.env.DEV ? 'http://127.0.0.1:3001' : window.location.origin

let socket: Socket | null = null

// Подключаемся к серверу, передавая JWT-токен для аутентификации сокета.
export function connectSocket(token: string): Socket {
  if (socket) socket.disconnect()
  socket = io(SERVER_URL, { auth: { token } })
  return socket
}

export function getSocket(): Socket | null {
  return socket
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
}

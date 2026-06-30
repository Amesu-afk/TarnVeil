import { io, type Socket } from 'socket.io-client'
import { Capacitor } from '@capacitor/core'

// Адрес сокет-сервера — та же логика, что и для HTTP в api.ts:
//  dev → локальный; Android (Capacitor) → абсолютный прод; веб → origin страницы.
const PROD_API = 'https://tarnveil.ru'
const DEV_HOST =
  typeof window !== 'undefined' && window.location.hostname
    ? window.location.hostname
    : 'localhost'
const SERVER_URL = import.meta.env.DEV
  ? `http://${DEV_HOST}:3001`
  : Capacitor.isNativePlatform()
    ? PROD_API
    : window.location.origin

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

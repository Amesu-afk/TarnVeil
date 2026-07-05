import { io, type Socket } from 'socket.io-client'
import { Capacitor } from '@capacitor/core'
import { api } from './api'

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
  // Сервер мог отклонить по бану/протухшей сессии (см. socket.ts на бэкенде). Сами причину
  // тут не форматируем — дергаем /auth/me, его авторитетный 401/403 запускает тот же
  // глобальный обработчик сессии (api.ts), что и любой обычный HTTP-запрос.
  socket.on('connect_error', () => {
    api.me(token).catch(() => {})
  })
  return socket
}

export function getSocket(): Socket | null {
  return socket
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
}

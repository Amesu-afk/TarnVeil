import { io, type Socket } from 'socket.io-client'
import { Capacitor } from '@capacitor/core'
import { api, IS_ELECTRON } from './api'

// Адрес сокет-сервера — та же логика, что и для HTTP в api.ts:
//  dev → локальный; Android (Capacitor) и Electron → абсолютный прод; веб → origin страницы.
const PROD_API = 'https://tarnveil.ru'
const DEV_HOST =
  typeof window !== 'undefined' && window.location.hostname
    ? window.location.hostname
    : 'localhost'
const SERVER_URL = import.meta.env.DEV
  ? `http://${DEV_HOST}:3001`
  : Capacitor.isNativePlatform() || IS_ELECTRON
    ? PROD_API
    : window.location.origin

let socket: Socket | null = null

// Подключаемся к серверу, передавая JWT-токен для аутентификации сокета.
export function connectSocket(token: string): Socket {
  if (socket) socket.disconnect()
  socket = io(SERVER_URL, { auth: { token } })
  // Смена пароля выдаёт новый токен, а сокеты старого сервер рвёт принудительно. Ошибка
  // или разрыв ПО УЖЕ ЗАМЕНЁННОМУ токену — не повод трогать сессию: приложение само
  // пересоздаёт сокет с новым токеном (AppData следит за token), проверка только разлогинила бы.
  const tokenStillCurrent = () => {
    try {
      return localStorage.getItem('token') === token
    } catch {
      return true
    }
  }
  // Сервер мог отклонить по бану/протухшей сессии (см. socket.ts на бэкенде). Сами причину
  // тут не форматируем — дергаем /auth/me, его авторитетный 401/403 запускает тот же
  // глобальный обработчик сессии (api.ts), что и любой обычный HTTP-запрос.
  socket.on('connect_error', () => {
    if (tokenStillCurrent()) api.me(token).catch(() => {})
  })
  // 'io server disconnect' — сервер закрыл соединение сам (отзыв сессии, истёкший JWT, бан);
  // socket.io после такого НЕ переподключается, и без проверки realtime молча умер бы.
  // Пауза даёт устройству, которое само сменило пароль, успеть сохранить новый токен —
  // тогда проверка не нужна; всем остальным /auth/me вернёт честный 401/403 → экран входа.
  socket.on('disconnect', (reason) => {
    if (reason !== 'io server disconnect') return
    setTimeout(() => {
      if (tokenStillCurrent()) api.me(token).catch(() => {})
    }, 1000)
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

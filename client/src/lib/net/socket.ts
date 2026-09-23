import { io, type Socket } from 'socket.io-client'
import { Capacitor } from '@capacitor/core'
import { api, IS_DESKTOP } from './api'
import { currentToken } from './sessionToken'

// Адрес сокет-сервера — та же логика, что и для HTTP в api.ts:
//  dev → локальный; Android и desktop-оболочки → абсолютный прод; веб → origin страницы.
const PROD_API = 'https://tarnveil.ru'
const DEV_HOST =
  typeof window !== 'undefined' && window.location.hostname
    ? window.location.hostname
    : 'localhost'
const SERVER_URL = import.meta.env.DEV
  ? `http://${DEV_HOST}:3001`
  : Capacitor.isNativePlatform() || IS_DESKTOP
    ? PROD_API
    : window.location.origin

let socket: Socket | null = null

// Подключаемся к серверу, передавая JWT-токен для аутентификации сокета.
export function connectSocket(token: string): Socket {
  if (socket) socket.disconnect()
  // auth функцией, а не объектом: каждое переподключение берёт последний токен сессии.
  // Иначе после продления (sessionToken.ts) сокет переподключался бы со старым, а тот
  // рано или поздно истекает.
  const sock = io(SERVER_URL, { auth: (cb) => cb({ token: currentToken(token) }) })
  socket = sock
  // Смена пароля выдаёт новый токен, а сокеты старого сервер рвёт принудительно. Ошибка
  // или разрыв ПО УЖЕ ЗАМЕНЁННОМУ токену — не повод трогать сессию: приложение само
  // пересоздаёт сокет с новым токеном (AppData следит за token), проверка только разлогинила бы.
  const tokenStillCurrent = () => {
    try {
      return localStorage.getItem('token') === currentToken(token)
    } catch {
      return true
    }
  }
  // Сервер мог отклонить по бану/протухшей сессии (см. socket.ts на бэкенде). Сами причину
  // тут не форматируем — дергаем /auth/me, его авторитетный 401/403 запускает тот же
  // глобальный обработчик сессии (api.ts), что и любой обычный HTTP-запрос.
  sock.on('connect_error', () => {
    if (tokenStillCurrent()) api.me(token).catch(() => {})
  })
  // 'io server disconnect' — сервер закрыл соединение сам (отзыв сессии, истёкший JWT, бан);
  // socket.io после такого НЕ переподключается, и без проверки realtime молча умер бы.
  // Пауза даёт устройству, которое само сменило пароль, успеть сохранить новый токен —
  // тогда проверка не нужна; всем остальным /auth/me вернёт честный 401/403 → экран входа.
  // Если же сессия жива (сервер закрыл сокет по сроку токена, который уже продлён), —
  // переподключаемся: рукопожатие возьмёт свежий токен.
  sock.on('disconnect', (reason) => {
    if (reason !== 'io server disconnect') return
    setTimeout(() => {
      if (!tokenStillCurrent()) return
      api
        .me(token)
        .then(() => {
          if (socket === sock && !sock.connected) sock.connect()
        })
        .catch(() => {})
    }, 1000)
  })
  return sock
}

export function getSocket(): Socket | null {
  return socket
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
}

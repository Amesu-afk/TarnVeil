import { Capacitor } from '@capacitor/core'
import { PushNotifications, type Token, type ActionPerformed } from '@capacitor/push-notifications'
import { api } from './api'

// Push-уведомления (FCM) для нативной Android-сборки. На вебе всё это — no-op
// (Capacitor.isNativePlatform() === false), поэтому веб-клиент ведёт себя как раньше.

type TapHandler = (data: Record<string, unknown>) => void
let tapHandler: TapHandler | null = null
// Что делать при тапе по уведомлению (например, открыть нужный диалог) — задаёт Chat.tsx
export function onPushTap(h: TapHandler): void {
  tapHandler = h
}

let started = false
let currentToken: string | null = null
let currentAuthToken: string | null = null
let lastRegisteredToken: string | null = null

async function sendTokenToServer(token: string) {
  if (!currentAuthToken) return
  try {
    await api.registerPush(token, currentAuthToken)
    lastRegisteredToken = token
  } catch (err) {
    console.error('Failed to register push token on server:', err)
  }
}

// Слушатель для повторной отправки токена при появлении сети
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (currentToken && currentToken !== lastRegisteredToken) {
      sendTokenToServer(currentToken)
    }
  })
}

// Инициализация push на устройстве: каналы, разрешение, регистрация токена на сервере.
export async function initPush(authToken: string): Promise<void> {
  currentAuthToken = authToken
  if (!Capacitor.isNativePlatform()) return

  if (started) {
    if (currentToken && currentToken !== lastRegisteredToken) {
      sendTokenToServer(currentToken)
    }
    return
  }

  started = true
  try {
    // Каналы уведомлений Android: importance 4/5 = звук + heads-up; sound задаём явно,
    // т.к. на части прошивок канал без sound создаётся беззвучным. (Настройки существующего
    // канала Android потом менять не даёт — важно для первого создания.)
    await PushNotifications.createChannel({ id: 'messages', name: 'Сообщения', importance: 4, visibility: 1, sound: 'default' })
    await PushNotifications.createChannel({ id: 'calls', name: 'Звонки', importance: 5, visibility: 1, sound: 'default' })

    await PushNotifications.removeAllListeners()
    await PushNotifications.addListener('registration', (t: Token) => {
      currentToken = t.value
      sendTokenToServer(t.value)
    })
    await PushNotifications.addListener('registrationError', (err) => {
      console.error('Push registration error:', err)
    })
    // Тап по уведомлению, когда приложение было свёрнуто/закрыто
    await PushNotifications.addListener('pushNotificationActionPerformed', (action: ActionPerformed) => {
      tapHandler?.(action.notification.data || {})
    })

    const perm = await PushNotifications.requestPermissions()
    if (perm.receive !== 'granted') {
      started = false
      return
    }
    await PushNotifications.register()
  } catch (err) {
    console.error('Push init failed:', err)
    started = false
  }
}

// Снять регистрацию токена (при выходе из аккаунта), чтобы пуши не шли бывшему пользователю.
export async function stopPush(authToken: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    if (currentToken) {
      await api.unregisterPush(currentToken, authToken).catch(() => {})
      currentToken = null
    }
    await PushNotifications.removeAllListeners()
  } catch {
    /* игнор */
  }
  started = false
}

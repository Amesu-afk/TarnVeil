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

// Инициализация push на устройстве: каналы, разрешение, регистрация токена на сервере.
export async function initPush(authToken: string): Promise<void> {
  if (started || !Capacitor.isNativePlatform()) return
  started = true
  try {
    // Каналы уведомлений Android: у звонков выше важность и свой звук
    await PushNotifications.createChannel({ id: 'messages', name: 'Сообщения', importance: 4, visibility: 1 })
    await PushNotifications.createChannel({ id: 'calls', name: 'Звонки', importance: 5, visibility: 1, sound: 'default' })

    await PushNotifications.removeAllListeners()
    await PushNotifications.addListener('registration', (t: Token) => {
      currentToken = t.value
      api.registerPush(t.value, authToken).catch(() => {})
    })
    await PushNotifications.addListener('registrationError', () => {})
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
  } catch {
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

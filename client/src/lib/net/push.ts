import { Capacitor } from '@capacitor/core'
import { PushNotifications, type Token, type ActionPerformed } from '@capacitor/push-notifications'
import { api } from './api'
import { clearNativeNotificationSession, onNativeNotificationAction } from '../platform/nativeNotifications'

// Push-уведомления (FCM) для нативной Android-сборки. На вебе всё это — no-op
// (Capacitor.isNativePlatform() === false), поэтому веб-клиент ведёт себя как раньше.

type TapHandler = (data: Record<string, unknown>) => void
let tapHandler: TapHandler | null = null
// Что делать при тапе по уведомлению (например, открыть нужный диалог) — задаёт Chat.tsx
export function onPushTap(h: TapHandler): () => void {
  tapHandler = h
  return () => {
    if (tapHandler === h) tapHandler = null
  }
}

let started = false
let currentToken: string | null = null
let currentAuthToken: string | null = null
let lastRegisteredToken: string | null = null
let nativeActionListenerStarted = false

// Android never lets an app change the sound of an existing notification channel.
// v2 forces devices that already created the old channel with the invalid
// res/raw/default sound to create a clean channel with the system default sound.
const MESSAGE_CHANNEL_ID = 'messages_v2'
const CALL_CHANNEL_ID = 'calls_v2'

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
      void sendTokenToServer(currentToken)
    }
  })
}

// Инициализация push на устройстве: каналы, разрешение, регистрация токена на сервере.
export async function initPush(authToken: string): Promise<void> {
  currentAuthToken = authToken
  if (!Capacitor.isNativePlatform()) return

  if (!nativeActionListenerStarted) {
    try {
      await onNativeNotificationAction((data) => tapHandler?.(data))
      nativeActionListenerStarted = true
    } catch (error) {
      console.error('Native notification action listener failed:', error)
    }
  }

  if (started) {
    if (currentToken && currentToken !== lastRegisteredToken) {
      void sendTokenToServer(currentToken)
    }
    return
  }

  started = true
  try {
    // Каналы Android: importance 4/5 = звук + heads-up. Поле sound не задаём:
    // Capacitor трактует "default" как имя файла res/raw/default, а не системный звук.
    await PushNotifications.createChannel({
      id: MESSAGE_CHANNEL_ID,
      name: 'Сообщения',
      importance: 4,
      visibility: 1,
      vibration: true,
    })
    await PushNotifications.createChannel({
      id: CALL_CHANNEL_ID,
      name: 'Звонки',
      importance: 5,
      visibility: 1,
      vibration: true,
    })

    await PushNotifications.removeAllListeners()
    await PushNotifications.addListener('registration', (t: Token) => {
      currentToken = t.value
      void sendTokenToServer(t.value)
    })
    await PushNotifications.addListener('registrationError', (err) => {
      console.error('Push registration error:', err)
    })
    await PushNotifications.addListener('pushNotificationReceived', () => {
      // Foreground display is handled by presentationOptions in capacitor.config.ts.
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
  const tokenToUnregister = currentToken
  // Локальные секреты и уже показанные уведомления убираем ДО сети: выход должен
  // оставаться безопасным даже офлайн или если приложение закроется через секунду.
  started = false
  currentToken = null
  currentAuthToken = null
  lastRegisteredToken = null
  await Promise.all([
    clearNativeNotificationSession().catch(() => {}),
    PushNotifications.removeAllListeners().catch(() => {}),
    PushNotifications.removeAllDeliveredNotifications().catch(() => {}),
    tokenToUnregister ? api.unregisterPush(tokenToUnregister, authToken).catch(() => {}) : Promise.resolve(),
  ])
}

import { Capacitor } from '@capacitor/core'
import { api } from './api'
import { IS_DESKTOP } from './platform'

// Web Push для браузера и установленной PWA. Это единственный канал, который достаёт
// до человека, когда вкладка закрыта или свёрнута: сокета в этот момент нет, а серверу
// свёрнутая вкладка выглядит так же, как закрытая (см. app_state в AppData).
// В Capacitor и десктопных оболочках не используется — у них свои уведомления (FCM/системные).

export type WebPushState =
  /** Браузер не умеет Web Push (или мы внутри нативной оболочки) */
  | 'unsupported'
  /** Сервер без ключей VAPID — подписываться не на что */
  | 'unavailable'
  /** Человек запретил уведомления в браузере: включить можно только в настройках сайта */
  | 'denied'
  /** Поддерживается, но подписки нет */
  | 'off'
  /** Подписан */
  | 'on'

export function webPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    !Capacitor.isNativePlatform() &&
    !IS_DESKTOP &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!webPushSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) return null
  return registration.pushManager.getSubscription()
}

// Публичный ключ приходит строкой base64url — браузеру нужен он же байтами.
// Буфер создаём явно: голый `new Uint8Array(n)` выводится как Uint8Array<ArrayBufferLike>,
// а applicationServerKey требует именно ArrayBuffer (та же грабля, что с вложениями).
function keyToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

function toPayload(subscription: PushSubscription) {
  const json = subscription.toJSON()
  return {
    endpoint: subscription.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' }
  }
}

export async function webPushState(): Promise<WebPushState> {
  if (!webPushSupported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  const subscription = await currentSubscription()
  return subscription ? 'on' : 'off'
}

/** Спросить разрешение и подписаться. Возвращает состояние ПОСЛЕ попытки. */
export async function enableWebPush(authToken: string): Promise<WebPushState> {
  if (!webPushSupported()) return 'unsupported'

  const { key } = await api.webPushKey().catch(() => ({ key: null }))
  // Ключа нет — просить разрешение бессмысленно и невежливо: отказ браузер запоминает,
  // и потом включить уведомления можно будет только через его настройки.
  if (!key) return 'unavailable'

  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off'

  const registration = await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      // Без userVisibleOnly Chrome подписку не выдаёт: он требует, чтобы каждый push
      // заканчивался видимым уведомлением, а не тихой фоновой работой.
      userVisibleOnly: true,
      applicationServerKey: keyToBytes(key)
    }))

  await api.subscribeWebPush(toPayload(subscription), authToken)
  return 'on'
}

/** Отписаться совсем: и на сервере, и в браузере. */
export async function disableWebPush(authToken: string): Promise<WebPushState> {
  const subscription = await currentSubscription()
  if (!subscription) return webPushState()
  await api.unsubscribeWebPush(subscription.endpoint, authToken).catch(() => {})
  await subscription.unsubscribe().catch(() => {})
  return webPushState()
}

// Держим сервер в курсе уже существующей подписки. Нужно на каждый вход: браузер вправе
// сменить endpoint сам, а один и тот же браузер мог войти ДРУГИМ аккаунтом — тогда
// подписку надо перепривязать, иначе уведомления продолжали бы уходить прежнему владельцу.
export async function syncWebPush(authToken: string): Promise<void> {
  try {
    if (!webPushSupported() || Notification.permission !== 'granted') return
    const subscription = await currentSubscription()
    if (!subscription) return
    await api.subscribeWebPush(toPayload(subscription), authToken)
  } catch {
    // Уведомления — удобство, а не условие работы приложения.
  }
}

// Выход из аккаунта: подписку в браузере оставляем (разрешение уже дано, повторно
// спрашивать незачем), но на сервере снимаем — иначе ушедший продолжал бы получать
// уведомления на это устройство.
export async function detachWebPush(authToken: string): Promise<void> {
  try {
    const subscription = await currentSubscription()
    if (subscription) await api.unsubscribeWebPush(subscription.endpoint, authToken)
  } catch {
    /* игнорируем: выход не должен упираться в уведомления */
  }
}

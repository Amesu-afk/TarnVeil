import { Capacitor } from '@capacitor/core'
import { api } from './api'
import { IS_DESKTOP } from '../platform/platform'

// Уведомления браузера (Web Push) в TarnVeil ВЫКЛЮЧЕНЫ намеренно.
//
// Показывать их можно было только системной плашкой Windows: у веб-уведомления нет
// никаких стилей — ни скругления, ни шрифта, ни анимации, всё рисует ОС. В приложении
// вместо этого есть своя плашка с быстрым ответом (shell/MessageToasts), звук и счётчик
// в заголовке вкладки (lib/tabBadge) — они выглядят как остальной интерфейс.
//
// Здесь остаётся только уборка: у тех, кто успел подписаться, подписку надо снять —
// иначе сервер продолжал бы слать им уведомления, которых они больше не просили.
// Канал для Android и десктопа не тронут: там уведомления рисует сама оболочка.
//
// Чем это оплачено: до ЗАКРЫТОЙ вкладки достучаться больше нечем, поэтому звонок
// человеку с закрытым браузером сразу отвечает «недоступен» (см. socket/calls.ts).

function webPushAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    !Capacitor.isNativePlatform() &&
    !IS_DESKTOP &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  )
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!webPushAvailable()) return null
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) return null
  return registration.pushManager.getSubscription()
}

/**
 * Снять подписку, оставшуюся с тех пор, когда уведомления браузера были включены.
 * Вызывается при входе; когда подписок не осталось, ничего не делает.
 */
export async function cleanupWebPush(authToken: string): Promise<void> {
  try {
    const subscription = await currentSubscription()
    if (!subscription) return
    await api.unsubscribeWebPush(subscription.endpoint, authToken).catch(() => {})
    await subscription.unsubscribe().catch(() => {})
  } catch {
    // Уборка не должна мешать входу.
  }
}

// Выход из аккаунта: на всякий случай снимаем подписку и на сервере тоже — у ушедшего
// не должно остаться привязки к этому браузеру.
export async function detachWebPush(authToken: string): Promise<void> {
  try {
    const subscription = await currentSubscription()
    if (subscription) await api.unsubscribeWebPush(subscription.endpoint, authToken)
  } catch {
    /* игнорируем: выход не должен упираться в уведомления */
  }
}

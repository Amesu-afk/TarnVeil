import webpush from 'web-push'
import { prisma } from './prisma'

// Web Push — второй канал доставки рядом с FCM, для браузеров и установленной PWA.
// Он единственный достаёт до человека, когда вкладка ЗАКРЫТА: сокета в этот момент нет,
// а свёрнутая вкладка серверу выглядит так же, как закрытая (см. app_state в presence).
//
// Ключи VAPID — пара, которой сервер подписывает запросы к push-сервису браузера. Публичный
// уезжает клиенту в подписку, приватный не покидает сервер. Пары нет — канал просто выключен,
// как и FCM без файла сервис-аккаунта: код можно выкатить раньше, чем заведены ключи.
// Сгенерировать: npx web-push generate-vapid-keys
const publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim()
const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim()
// Контакт на случай, если push-сервис захочет пожаловаться на отправителя. Своя почта
// или адрес сайта; без схемы mailto:/https: библиотека ключи не примет.
const subject = (process.env.VAPID_SUBJECT || 'https://tarnveil.ru/').trim()

let enabled = false
if (publicKey && privateKey) {
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey)
    enabled = true
    console.log('🔔 Web Push включён')
  } catch (e) {
    console.warn('🔕 Web Push не инициализирован:', (e as Error).message)
  }
} else {
  console.log('🔕 Web Push выключен: нет VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY')
}

export function webPushEnabled(): boolean {
  return enabled
}

/** Публичный ключ для клиента. null — канал выключен, подписываться не на что. */
export function vapidPublicKey(): string | null {
  return enabled ? publicKey : null
}

export interface WebPushPayload {
  title: string
  body: string
  data?: Record<string, string>
}

// Отправить на все браузеры пользователя. Проверку настроек уведомлений и «не беспокоить»
// делает вызывающий (sendPushToUser) — здесь только доставка.
export async function sendWebPushToUser(userId: string, payload: WebPushPayload): Promise<void> {
  if (!enabled) return
  const subs = await prisma.webPushSubscription.findMany({
    where: { userId },
    select: { id: true, endpoint: true, p256dh: true, auth: true }
  })
  if (subs.length === 0) return

  const body = JSON.stringify(payload)
  const dead: string[] = []
  const alive: string[] = []

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          // Звонок ждать не может: TTL держим коротким, чтобы push-сервис не доставил
          // уведомление о вызове через полчаса, когда звонить уже давно перестали.
          { TTL: payload.data?.type === 'call' ? 45 : 600, urgency: 'high' }
        )
        alive.push(sub.id)
      } catch (e) {
        // 404/410 — подписка отозвана браузером (вкладку разрешили заново, чистка данных,
        // удалённая PWA). Такие храним зря: они уже никогда не оживут.
        const status = (e as { statusCode?: number }).statusCode
        if (status === 404 || status === 410) dead.push(sub.id)
        else console.warn('web push send error:', status ?? '', (e as Error).message)
      }
    })
  )

  if (dead.length) await prisma.webPushSubscription.deleteMany({ where: { id: { in: dead } } })
  if (alive.length) {
    await prisma.webPushSubscription
      .updateMany({ where: { id: { in: alive } }, data: { lastUsedAt: new Date() } })
      .catch(() => {})
  }
}

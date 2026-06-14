import { initializeApp, cert } from 'firebase-admin/app'
import { getMessaging } from 'firebase-admin/messaging'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { prisma } from './prisma'

// Push-уведомления через Firebase Cloud Messaging (FCM).
// Сервис-аккаунт берём из файла: путь в FIREBASE_SERVICE_ACCOUNT или ./firebase-service-account.json
// рядом с рабочей папкой сервера. Если файла нет — push просто выключен (сервер работает как обычно),
// чтобы можно было выкатить код до того, как заведён Firebase, и чтобы локалка не требовала ключей.
let enabled = false
try {
  const path = process.env.FIREBASE_SERVICE_ACCOUNT || join(process.cwd(), 'firebase-service-account.json')
  if (existsSync(path)) {
    const serviceAccount = JSON.parse(readFileSync(path, 'utf8'))
    initializeApp({ credential: cert(serviceAccount) })
    enabled = true
    console.log('🔔 Push (FCM) включён')
  } else {
    console.log(`🔕 Push (FCM) выключен: нет файла сервис-аккаунта (${path})`)
  }
} catch (e) {
  console.warn('🔕 Push (FCM) не инициализирован:', (e as Error).message)
}

export function pushEnabled(): boolean {
  return enabled
}

interface PushPayload {
  title: string
  body: string
  data?: Record<string, string>
}

// Отправить push на все устройства пользователя. Мёртвые токены (приложение удалено /
// токен протух) сами вычищаются из БД. channelId — канал уведомлений на устройстве
// ('messages' для лички, 'calls' для звонков — с разным звуком/важностью).
export async function sendPushToUser(userId: string, payload: PushPayload, channelId = 'messages'): Promise<void> {
  if (!enabled) return
  const rows = await prisma.pushToken.findMany({ where: { userId }, select: { token: true } })
  if (rows.length === 0) return
  const tokens = rows.map((r) => r.token)
  try {
    const res = await getMessaging().sendEachForMulticast({
      tokens,
      notification: { title: payload.title, body: payload.body },
      data: payload.data ?? {},
      android: {
        priority: 'high',
        notification: { channelId, sound: 'default' }
      }
    })
    const dead: string[] = []
    res.responses.forEach((r, i) => {
      if (r.success) return
      const code = r.error?.code
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token' ||
        code === 'messaging/invalid-argument'
      ) {
        dead.push(tokens[i])
      }
    })
    if (dead.length) await prisma.pushToken.deleteMany({ where: { token: { in: dead } } })
  } catch (e) {
    console.warn('push send error:', (e as Error).message)
  }
}

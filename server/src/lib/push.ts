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

export type PushCategory = 'dm' | 'mention' | 'call'

// Канал уведомлений на устройстве (звук/важность) по категории.
const ANDROID_CHANNEL: Record<PushCategory, string> = { dm: 'messages_v2', mention: 'messages_v2', call: 'calls_v2' }
// Какое поле User проверять для категории (dndEnabled проверяется отдельно, для всех разом).
const PREF_FIELD: Record<PushCategory, 'notifyDm' | 'notifyMention' | 'notifyCall'> = {
  dm: 'notifyDm',
  mention: 'notifyMention',
  call: 'notifyCall'
}

// Отправить push на все устройства пользователя, если у него включена эта категория
// уведомлений и не включено общее "не беспокоить". Мёртвые токены (приложение удалено /
// токен протух) сами вычищаются из БД.
//
// Вызывается fire-and-forget из socket.ts (не везде на вызывающей стороне есть .catch()),
// поэтому ВСЁ тело — в одном try/catch: необработанный reject уронил бы весь процесс
// (Node 24 по умолчанию завершает процесс на unhandledRejection), а не просто пропустил один пуш.
export async function sendPushToUser(userId: string, payload: PushPayload, category: PushCategory): Promise<void> {
  if (!enabled) return
  try {
    const me = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        dndEnabled: true,
        notifyDm: true,
        notifyMention: true,
        notifyCall: true,
        pushTokens: { select: { token: true } }
      }
    })
    if (!me || me.dndEnabled || !me[PREF_FIELD[category]]) return
    if (me.pushTokens.length === 0) return
    const tokens = me.pushTokens.map((t) => t.token)

    const res = await getMessaging().sendEachForMulticast({
      tokens,
      notification: { title: payload.title, body: payload.body },
      data: payload.data ?? {},
      android: {
        priority: 'high',
        notification: { channelId: ANDROID_CHANNEL[category], sound: 'default' }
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

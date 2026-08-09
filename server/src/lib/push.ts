import { initializeApp, cert } from 'firebase-admin/app'
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { prisma } from './prisma'
import { sendWebPushToUser, webPushEnabled } from './webPush'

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

// Есть ли куда доставить уведомление ИМЕННО ЭТОМУ человеку: устройство с FCM-токеном
// (Android) или подписанный браузер (веб, PWA). Звонки спрашивают это, а не «включён ли
// канал вообще»: без адресата звонящий слышал бы гудки все 45 секунд впустую, хотя
// вызываемому уже сейчас нечем зазвонить.
export async function hasPushTarget(userId: string): Promise<boolean> {
  if (!enabled && !webPushEnabled()) return false
  const [tokens, subs] = await Promise.all([
    enabled ? prisma.pushToken.count({ where: { userId } }) : Promise.resolve(0),
    webPushEnabled() ? prisma.webPushSubscription.count({ where: { userId } }) : Promise.resolve(0)
  ])
  return tokens > 0 || subs > 0
}

interface PushPayload {
  title: string
  body: string
  data?: Record<string, string>
}

export type PushCategory = 'dm' | 'groupDm' | 'mention' | 'call' | 'event' | 'security'

// Канал уведомлений на устройстве (звук/важность) по категории. Отдельного канала для
// событий не заводим: он появился бы только в пересобранном APK, а «messages_v2» уже есть
// на всех установленных.
const ANDROID_CHANNEL: Record<PushCategory, string> = {
  dm: 'messages_v2',
  groupDm: 'messages_v2',
  mention: 'messages_v2',
  call: 'calls_v2',
  event: 'messages_v2',
  security: 'messages_v2'
}
// Какое поле User проверять для категории (dndEnabled проверяется отдельно, для всех разом).
// Групповая личка идёт под настройкой лички: для пользователя это тот же раздел «Сообщения».
// null — у категории нет тумблера: вход в аккаунт нельзя «отключить в настройках», иначе
// тот, кто увёл пароль, первым делом выключил бы себе слежку.
const PREF_FIELD: Record<PushCategory, 'notifyDm' | 'notifyMention' | 'notifyCall' | 'notifyEvent' | null> = {
  dm: 'notifyDm',
  groupDm: 'notifyDm',
  mention: 'notifyMention',
  call: 'notifyCall',
  event: 'notifyEvent',
  security: null
}

// Отправить push на все устройства пользователя, если у него включена эта категория
// уведомлений и не включено общее "не беспокоить". Мёртвые токены (приложение удалено /
// токен протух) сами вычищаются из БД.
//
// Вызывается fire-and-forget из socket/ (не везде на вызывающей стороне есть .catch()),
// поэтому ВСЁ тело — в одном try/catch: необработанный reject уронил бы весь процесс
// (Node 24 по умолчанию завершает процесс на unhandledRejection), а не просто пропустил один пуш.
export async function sendPushToUser(userId: string, payload: PushPayload, category: PushCategory): Promise<void> {
  if (!enabled && !webPushEnabled()) return
  try {
    const me = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        dndEnabled: true,
        notifyDm: true,
        notifyMention: true,
        notifyCall: true,
        notifyEvent: true,
        pushTokens: { select: { token: true, platform: true } }
      }
    })
    const prefField = PREF_FIELD[category]
    if (!me || me.dndEnabled || (prefField !== null && !me[prefField])) return

    // Для локальной расшифровки уведомления нужен открытый ключ отправителя: сам текст
    // сервер прочитать не может. Достаём его ОДИН раз — он нужен и Android, и браузеру:
    // service worker читает ту же IndexedDB, что и страница, и расшифровывает тем же
    // приватным ключом (см. client/public/sw.js). Раньше браузеру шифротекст не слался
    // вовсе, и в уведомлении вместо сообщения было безликое «🔒 Новое сообщение».
    const data: Record<string, string> = { ...(payload.data ?? {}), title: payload.title, body: payload.body }
    if (category === 'dm' && data.fromUserId) {
      const sender = await prisma.user.findUnique({
        where: { id: data.fromUserId },
        select: { pubKey: true, avatarUrl: true }
      })
      if (sender?.pubKey && data.encrypted === '1') data.senderPubKey = sender.pubKey
      // Аватарка отправителя вместо общего значка приложения: уведомление сразу
      // говорит, КТО написал, ещё до чтения. Путь отдаём без подписи — доступ к
      // /uploads закрыт медиа-токеном, и он есть у самого получателя (см. sw.js).
      if (sender?.avatarUrl) data.senderAvatar = sender.avatarUrl
    }
    // Нагрузка ограничена ~4 КБ и у FCM, и у Web Push. Зашифрованный текст обрезать до
    // расшифровки нельзя, поэтому в редком случае длинного сообщения оставляем только
    // метаданные действия, а превью показываем общее.
    if (Buffer.byteLength(JSON.stringify(data), 'utf8') > 3500) {
      delete data.content
      data.previewUnavailable = 'too_large'
    }

    const webData = { ...data }
    delete webData.title
    delete webData.body
    await sendWebPushToUser(userId, { title: payload.title, body: payload.body, data: webData }).catch((e) =>
      console.warn('web push error:', (e as Error).message)
    )

    if (!enabled || me.pushTokens.length === 0) return
    const tokens = me.pushTokens.map((t) => t.token)

    const dead: string[] = []
    const send = async (message: MulticastMessage) => {
      if (message.tokens.length === 0) return
      const res = await getMessaging().sendEachForMulticast(message)
      res.responses.forEach((response, i) => {
        if (response.success) return
        const code = response.error?.code
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token' ||
          code === 'messaging/invalid-argument'
        ) {
          dead.push(message.tokens[i])
        }
      })
    }

    // Data-only с действиями («Ответить»/«Прочитано») умеет только личка 1:1: APK разбирает
    // её сам (TarnVeilMessagingService, type == "dm"). Групповая личка и остальные категории
    // идут обычным notification-payload — их показывает Capacitor-плагин, поэтому уведомление
    // приходит и на уже установленные APK, без пересборки.
    if (category === 'dm') {
      const actionTokens = me.pushTokens.filter((t) => t.platform === 'android-actions-v1').map((t) => t.token)
      const legacyTokens = me.pushTokens.filter((t) => t.platform !== 'android-actions-v1').map((t) => t.token)
      // New APKs receive data-only DMs for local decryption and actions.
      await send({ tokens: actionTokens, data, android: { priority: 'high' } })
      // Old APKs must keep receiving the ordinary notification until upgraded.
      const legacyData = { ...(payload.data ?? {}) }
      delete legacyData.content
      await send({
        tokens: legacyTokens,
        notification: { title: payload.title, body: payload.body },
        data: legacyData,
        android: {
          priority: 'high',
          notification: { channelId: ANDROID_CHANNEL[category], sound: 'default' }
        }
      })
    } else {
      await send({
        tokens,
        notification: { title: payload.title, body: payload.body },
        data: payload.data ?? {},
        android: {
          priority: 'high',
          notification: { channelId: ANDROID_CHANNEL[category], sound: 'default' }
        }
      })
    }
    if (dead.length) await prisma.pushToken.deleteMany({ where: { token: { in: dead } } })
  } catch (e) {
    console.warn('push send error:', (e as Error).message)
  }
}

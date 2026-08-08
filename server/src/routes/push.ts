import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { requireActiveUser } from '../lib/requireActiveUser'
import { decryptDM, encryptDM } from '../lib/dmCrypto'
import { emitToUser } from '../lib/realtime'
import { sendPushToUser } from '../lib/push'
import { vapidPublicKey } from '../lib/webPush'
import { userCardSelect } from '../lib/userSelect'

// Регистрация/снятие токенов устройств для push-уведомлений (FCM) и подписок браузеров
// на Web Push.
export async function pushRoutes(app: FastifyInstance) {
  // Публичный ключ VAPID для подписки браузера. Не секрет — его и так видно в подписке,
  // поэтому отдаём без авторизации: экран входа тоже вправе узнать, доступен ли канал.
  // null — Web Push на сервере не настроен, клиенту подписываться не на что.
  app.get('/push/web/key', async (_request, reply) => {
    return reply.send({ key: vapidPublicKey() })
  })

  // Подписать браузер. endpoint уникален: тот же браузер, вошедший другим аккаунтом,
  // перепривязывается, а не заводит вторую подписку — иначе прежний владелец продолжал бы
  // получать чужие уведомления на это же устройство.
  app.post('/push/web/subscribe', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { endpoint, keys } = (request.body ?? {}) as {
      endpoint?: string
      keys?: { p256dh?: string; auth?: string }
    }
    const url = (endpoint ?? '').trim()
    const p256dh = (keys?.p256dh ?? '').trim()
    const auth = (keys?.auth ?? '').trim()
    if (!url || !p256dh || !auth) return reply.code(400).send({ error: 'Подписка неполная' })
    if (!/^https:\/\//i.test(url)) return reply.code(400).send({ error: 'Некорректный адрес подписки' })

    const userAgent = (request.headers['user-agent'] ?? '').slice(0, 200) || null
    await prisma.webPushSubscription.upsert({
      where: { endpoint: url },
      create: { endpoint: url, p256dh, auth, userId: user.userId, userAgent },
      update: { p256dh, auth, userId: user.userId, userAgent, lastUsedAt: new Date() }
    })
    return reply.send({ ok: true })
  })

  // Отписать браузер (выключили тумблер или вышли из аккаунта).
  app.post('/push/web/unsubscribe', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { endpoint } = (request.body ?? {}) as { endpoint?: string }
    const url = (endpoint ?? '').trim()
    if (url) await prisma.webPushSubscription.deleteMany({ where: { endpoint: url, userId: user.userId } })
    return reply.send({ ok: true })
  })

  // Привязать токен устройства к текущему пользователю (вызывается клиентом после входа)
  app.post('/push/register', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { token, platform } = (request.body ?? {}) as { token?: string; platform?: string }
    const t = (token ?? '').trim()
    if (!t) return reply.code(400).send({ error: 'Нет токена' })
    // token уникален: если устройство раньше принадлежало другому юзеру — перепривязываем
    await prisma.pushToken.upsert({
      where: { token: t },
      create: { token: t, userId: user.userId, platform: (platform ?? 'android').slice(0, 20) },
      update: { userId: user.userId, platform: (platform ?? 'android').slice(0, 20) }
    })
    return reply.send({ ok: true })
  })

  // Отвязать токен (при выходе из аккаунта)
  app.post('/push/unregister', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { token } = (request.body ?? {}) as { token?: string }
    const t = (token ?? '').trim()
    if (t) await prisma.pushToken.deleteMany({ where: { token: t, userId: user.userId } })
    return reply.send({ ok: true })
  })

  // Inline reply from an Android notification. The native client encrypts E2EE
  // text before this request, so the server still never receives its plaintext.
  app.post('/push/reply', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { recipientId, content: rawContent, clientId: rawClientId } = (request.body ?? {}) as {
      recipientId?: string
      content?: string
      clientId?: string
    }
    const recipient = (recipientId ?? '').trim()
    const content = (rawContent ?? '').trim()
    const clientId = (rawClientId ?? '').trim().slice(0, 100)
    const isE2E = content.startsWith('e2e:v1:')
    const maxLength = isE2E ? 8000 : 2000
    if (!recipient || recipient === user.userId || !content || content.length > maxLength || !clientId) {
      return reply.code(400).send({ error: 'Некорректный ответ' })
    }

    const friendship = await prisma.friendship.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { requesterId: user.userId, addresseeId: recipient },
          { requesterId: recipient, addresseeId: user.userId }
        ]
      },
      select: { id: true }
    })
    if (!friendship) return reply.code(403).send({ error: 'Личные сообщения доступны только друзьям' })

    const existing = await prisma.directMessage.findUnique({
      where: { senderId_clientId: { senderId: user.userId, clientId } },
      include: {
        sender: { select: userCardSelect },
        recipient: { select: userCardSelect }
      }
    })
    if (existing && existing.recipientId !== recipient) {
      return reply.code(409).send({ error: 'Идентификатор ответа уже использован' })
    }
    if (existing) {
      const existingContent = existing.content.startsWith('e2e:') ? existing.content : decryptDM(existing.content)
      if (existingContent !== content) return reply.code(409).send({ error: 'Идентификатор ответа уже использован' })
    }

    const created = !existing
    const message =
      existing ??
      (await prisma.directMessage.create({
        data: {
          senderId: user.userId,
          recipientId: recipient,
          clientId,
          content: isE2E ? content : encryptDM(content)
        },
        include: {
          sender: { select: userCardSelect },
          recipient: { select: userCardSelect }
        }
      }))

    const out = {
      id: message.id,
      clientId: message.clientId,
      replyToId: null,
      replyTo: null,
      content,
      createdAt: message.createdAt,
      editedAt: null,
      deletedAt: null,
      senderId: message.senderId,
      recipientId: message.recipientId,
      pinned: false,
      attachmentUrl: null,
      attachmentName: null,
      attachmentType: null,
      attachmentSize: null,
      reactions: [],
      sender: message.sender,
      recipient: message.recipient
    }
    if (created) {
      emitToUser(recipient, 'dm_message', out)
      emitToUser(user.userId, 'dm_message', out)
      sendPushToUser(
        recipient,
        {
          title: message.sender.displayName || message.sender.username,
          body: isE2E ? '🔒 Новое сообщение' : content,
          data: {
            type: 'dm',
            fromUserId: user.userId,
            messageId: message.id,
            encrypted: isE2E ? '1' : '0',
            content: isE2E ? content : '',
            hasAttachment: '0'
          }
        },
        'dm'
      ).catch(() => {})
    }
    return reply.send({ ok: true, message: out })
  })
}

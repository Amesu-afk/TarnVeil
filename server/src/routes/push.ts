import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { requireActiveUser } from '../lib/requireActiveUser'
import { canContact } from '../lib/friendship'
import { decryptDM, encryptDM } from '../lib/dmCrypto'
import { isValidE2EEBlob } from '../lib/e2ee'
import { parseDmThread } from '../lib/dmThread'
import { emitToUser } from '../lib/realtime'
import { sendPushToUser } from '../lib/push'
import { userCardSelect } from '../lib/userSelect'

// Регистрация/снятие токенов устройств для push-уведомлений (FCM).
//
// Подписки браузеров (Web Push) больше НЕ принимаются: уведомления в браузер не шлются
// (см. lib/push — там же причина). Осталась только отписка: она нужна, чтобы убрать
// подписки, созданные до этого решения, иначе они висели бы в базе мёртвым грузом.
export async function pushRoutes(app: FastifyInstance) {
  // Отписать браузер. Клиент зовёт это при входе и при выходе из аккаунта.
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
    if (!user.sessionId) return reply.code(401).send({ error: 'Требуется активная сессия устройства' })
    // token уникален: если устройство раньше принадлежало другому юзеру — перепривязываем
    await prisma.pushToken.upsert({
      where: { token: t },
      create: { token: t, userId: user.userId, sessionId: user.sessionId, platform: (platform ?? 'android').slice(0, 20) },
      update: { userId: user.userId, sessionId: user.sessionId, platform: (platform ?? 'android').slice(0, 20) }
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
    const { recipientId, content: rawContent, clientId: rawClientId, thread: rawThread } = (request.body ?? {}) as {
      recipientId?: string
      content?: string
      clientId?: string
      thread?: string
    }
    const recipient = (recipientId ?? '').trim()
    const content = (rawContent ?? '').trim()
    const clientId = (rawClientId ?? '').trim().slice(0, 100)
    const thread = parseDmThread(rawThread)
    const isE2E = isValidE2EEBlob(content)
    const maxLength = isE2E ? 8000 : 2000
    if (!recipient || recipient === user.userId || !content || content.length > maxLength || !clientId) {
      return reply.code(400).send({ error: 'Некорректный ответ' })
    }
    // Быстрый ответ из шторки тоже не должен превращать секретный чат в облачный.
    if (thread === 'secret' && !isE2E) return reply.code(400).send({ error: 'Секретный чат требует сквозного шифрования' })

    // Быстрый ответ из шторки идёт тем же правилом, что и обычная отправка:
    // дружба и отсутствие блокировки в любую сторону (canContact). Проверять только
    // дружбу нельзя — после блокировки переписка не должна оживать снова.
    if (!(await canContact(user.userId, recipient))) {
      return reply.code(403).send({ error: 'Личные сообщения доступны только друзьям' })
    }

    const existing = await prisma.directMessage.findUnique({
      where: { senderId_clientId: { senderId: user.userId, clientId } },
      include: {
        sender: { select: userCardSelect },
        recipient: { select: userCardSelect }
      }
    })
    if (existing && (existing.recipientId !== recipient || existing.thread !== thread)) {
      return reply.code(409).send({ error: 'Идентификатор ответа уже использован' })
    }
    if (existing) {
      const existingContent = isValidE2EEBlob(existing.content) ? existing.content : decryptDM(existing.content)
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
          thread,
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
      thread,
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
          body: isE2E || thread === 'secret' ? '🔒 Новое сообщение' : content,
          data: {
            type: 'dm',
            fromUserId: user.userId,
            messageId: message.id,
            thread,
            encrypted: isE2E ? '1' : '0',
            content: isE2E && thread === 'main' ? content : '',
            hasAttachment: '0'
          }
        },
        'dm'
      ).catch(() => {})
    }
    return reply.send({ ok: true, message: out })
  })
}

import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { canContact } from '../lib/friendship'
import { sendPushToUser } from '../lib/push'
import { decryptDM, encryptDM } from '../lib/dmCrypto'
import { isValidE2EEBlob } from '../lib/e2ee'
import { sanitizeAttachment, type Attachment } from '../lib/attachment'
import { REACTION_EMOJIS, summarizeReactions } from '../lib/reactions'
import { userCardSelect, userWithLastSeenSelect } from '../lib/userSelect'
import { parseDmThread, type DmThread } from '../lib/dmThread'
import type { MessageAck, ReactionAck, SocketContext } from './context'

interface DmSendPayload {
  clientId?: string
  replyToId?: string
  recipientId?: string
  content?: string
  thread?: string
  attachment?: Attachment
}

const dmMessageInclude = {
  sender: { select: userWithLastSeenSelect },
  recipient: { select: userWithLastSeenSelect },
  replyTo: {
    select: {
      id: true,
      content: true,
      senderId: true,
      attachmentUrl: true,
      attachmentName: true,
      attachmentType: true,
      editedAt: true,
      deletedAt: true,
      sender: { select: userCardSelect }
    }
  }
} as const

type DmMessageWithRelations = Prisma.DirectMessageGetPayload<{ include: typeof dmMessageInclude }>

function dmMessageOutput(message: DmMessageWithRelations) {
  const deliveredContent = message.deletedAt
    ? ''
    : isValidE2EEBlob(message.content)
      ? message.content
      : decryptDM(message.content)
  const deliveredReply = message.replyTo
    ? {
        ...message.replyTo,
        content: message.replyTo.deletedAt
          ? ''
          : isValidE2EEBlob(message.replyTo.content)
            ? message.replyTo.content
            : decryptDM(message.replyTo.content)
      }
    : null
  return {
    id: message.id,
    clientId: message.clientId,
    replyToId: message.replyToId,
    replyTo: deliveredReply,
    content: deliveredContent,
    kind: message.kind,
    thread: message.thread,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    deletedAt: message.deletedAt,
    senderId: message.senderId,
    recipientId: message.recipientId,
    pinned: message.pinned,
    attachmentUrl: message.attachmentUrl,
    attachmentName: message.attachmentName,
    attachmentType: message.attachmentType,
    attachmentSize: message.attachmentSize,
    sender: message.sender,
    recipient: message.recipient
  }
}

export function registerDirectMessageHandlers({ io, user, displayName, on }: SocketContext) {
  // Личное сообщение (текст или вложение). Только между друзьями. Эхо отправителю — как new_message в каналах.
  on('dm_send', async (payload: DmSendPayload, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const content = (payload?.content ?? '').trim()
      const recipientId = payload?.recipientId
      const thread: DmThread = parseDmThread(payload?.thread)
      const attachment = sanitizeAttachment(payload?.attachment, user.userId)
      const clientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : ''
      const replyToId = typeof payload?.replyToId === 'string' ? payload.replyToId.trim() : ''
      if (clientId && !/^[A-Za-z0-9:_-]{8,80}$/.test(clientId)) return fail('Некорректный идентификатор сообщения')
      if (replyToId && !/^[A-Za-z0-9_-]{8,80}$/.test(replyToId)) return fail('Некорректная ссылка на сообщение')
      // E2E-сообщение: клиент уже зашифровал текст (префикс e2e:v1:) — сервер видит
      // только шифроблоб, прочитать не может. Всё, что не является корректным E2EE v1,
      // считается обычным текстом и шифруется at-rest. Такой блоб длиннее открытого
      // текста, поэтому лимит для него выше, а серверный at-rest к нему НЕ применяется.
      const isE2E = isValidE2EEBlob(content)
      const maxLen = isE2E ? 8000 : 2000
      // Секретный поток существует только как E2EE: открытый текст туда не пускаем,
      // иначе один старый/чужой клиент тихо превратит «секретный» чат в облачный.
      if (thread === 'secret' && !isE2E) return fail('Секретный чат требует сквозного шифрования')
      // Пустой текст допустим, если есть вложение
      if ((!content && !attachment) || !recipientId || content.length > maxLen || recipientId === user.userId)
        return fail('Некорректное сообщение')

      if (!(await canContact(user.userId, recipientId))) return fail('Личные сообщения доступны только друзьям')

      const existing = clientId
        ? await prisma.directMessage.findUnique({
            where: { senderId_clientId: { senderId: user.userId, clientId } },
            include: dmMessageInclude
          })
        : null
      if (existing && (existing.recipientId !== recipientId || existing.thread !== thread))
        return fail('Идентификатор сообщения уже использован')

      if (!existing && replyToId) {
        const original = await prisma.directMessage.findUnique({
          where: { id: replyToId },
          select: { senderId: true, recipientId: true, thread: true }
        })
        const sameConversation =
          original &&
          original.thread === thread &&
          ((original.senderId === user.userId && original.recipientId === recipientId) ||
            (original.senderId === recipientId && original.recipientId === user.userId))
        if (!sameConversation) return fail('Исходное сообщение не найдено в этой переписке')
      }

      const created = !existing
      const message =
        existing ??
        (await prisma.directMessage.create({
          data: {
            clientId: clientId || null,
            replyToId: replyToId || null,
            senderId: user.userId,
            recipientId,
            thread,
            content: isE2E ? content : encryptDM(content), // E2E-блоб храним как есть; иначе at-rest
            attachmentUrl: attachment?.url ?? null,
            attachmentName: attachment?.name ?? null,
            attachmentType: attachment?.type ?? null,
            attachmentSize: attachment?.size ?? null
          },
          include: dmMessageInclude
        }))
      const out = dmMessageOutput(message)
      // Повторная попытка с тем же clientId тоже переотправляет событие:
      // клиенты дедуплицируют его по id, зато переживают потерянный ack/разрыв сети.
      io.to(`user:${recipientId}`).emit('dm_message', out)
      io.to(`user:${user.userId}`).emit('dm_message', out)
      if (created) {
        // Always target registered Android devices. A web/desktop foreground
        // socket is not evidence that the phone itself is in foreground.
        sendPushToUser(
          recipientId,
          {
            title: displayName,
            // E2E-текст серверу недоступен, а секретный чат не отдаёт содержимое
            // даже в push — шлём обезличенное уведомление.
            body: isE2E || thread === 'secret' ? '🔒 Новое сообщение' : content || '📎 Вложение',
            data: {
              type: 'dm',
              fromUserId: user.userId,
              messageId: message.id,
              thread,
              encrypted: isE2E ? '1' : '0',
              // Шифроблоб отдаём только обычному потоку: быстрый ответ из шторки
              // пока не умеет возвращать thread и иначе попал бы не в тот чат.
              content: isE2E && thread === 'main' ? content : '',
              hasAttachment: attachment ? '1' : '0'
            }
          },
          'dm'
        ).catch(() => {})
      }
      ack?.({ ok: true, message: out })
    } catch (error) {
      console.error('socket "dm_send":', error)
      fail('Не удалось сохранить сообщение')
    }
  })

  on('dm_edit', async (payload: { messageId?: string; content?: string }, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId : ''
      const content = (payload?.content ?? '').trim()
      const isE2E = isValidE2EEBlob(content)
      const maxLen = isE2E ? 8000 : 2000
      if (!messageId || !content || content.length > maxLen) return fail('Некорректный текст сообщения')

      const current = await prisma.directMessage.findUnique({ where: { id: messageId } })
      if (!current) return fail('Сообщение не найдено')
      if (current.senderId !== user.userId) return fail('Можно изменять только свои сообщения')
      if (current.deletedAt) return fail('Удалённое сообщение нельзя изменить')
      if (current.thread === 'secret' && !isE2E) return fail('Секретный чат требует сквозного шифрования')

      const message = await prisma.directMessage.update({
        where: { id: messageId },
        data: { content: isE2E ? content : encryptDM(content), editedAt: new Date() },
        include: dmMessageInclude
      })
      const out = dmMessageOutput(message)
      io.to(`user:${message.recipientId}`).emit('dm_message_updated', out)
      io.to(`user:${message.senderId}`).emit('dm_message_updated', out)
      ack?.({ ok: true, message: out })
    } catch (error) {
      console.error('socket "dm_edit":', error)
      fail('Не удалось изменить сообщение')
    }
  })

  on('dm_delete', async (payload: { messageId?: string }, ack?: MessageAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId : ''
      if (!messageId) return fail('Некорректное сообщение')

      const current = await prisma.directMessage.findUnique({ where: { id: messageId } })
      if (!current) return fail('Сообщение не найдено')
      if (current.senderId !== user.userId) return fail('Можно удалять только свои сообщения')

      const message = current.deletedAt
        ? await prisma.directMessage.findUniqueOrThrow({ where: { id: messageId }, include: dmMessageInclude })
        : (
            await prisma.$transaction([
              prisma.directMessageReaction.deleteMany({ where: { messageId } }),
              prisma.directMessage.update({
                where: { id: messageId },
                data: {
                  content: '',
                  deletedAt: new Date(),
                  pinned: false,
                  attachmentUrl: null,
                  attachmentName: null,
                  attachmentType: null,
                  attachmentSize: null
                },
                include: dmMessageInclude
              })
            ])
          )[1]
      const out = dmMessageOutput(message)
      io.to(`user:${message.recipientId}`).emit('dm_message_updated', out)
      io.to(`user:${message.senderId}`).emit('dm_message_updated', out)
      ack?.({ ok: true, message: out })
    } catch (error) {
      console.error('socket "dm_delete":', error)
      fail('Не удалось удалить сообщение')
    }
  })

  // Реакции в личке: повторный выбор того же эмодзи снимает свою реакцию.
  on('dm_reaction_toggle', async (payload: { messageId?: string; emoji?: string }, ack?: ReactionAck) => {
    const fail = (error: string) => ack?.({ ok: false, error })
    try {
      const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
      const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : ''
      if (!messageId || !REACTION_EMOJIS.has(emoji)) return fail('Недоступная реакция')

      const message = await prisma.directMessage.findUnique({
        where: { id: messageId },
        select: { senderId: true, recipientId: true, deletedAt: true }
      })
      if (!message) return fail('Сообщение не найдено')
      if (message.senderId !== user.userId && message.recipientId !== user.userId)
        return fail('Нет доступа к сообщению')
      if (message.deletedAt) return fail('Нельзя реагировать на удалённое сообщение')

      const key = { messageId_userId_emoji: { messageId, userId: user.userId, emoji } }
      const existing = await prisma.directMessageReaction.findUnique({ where: key, select: { id: true } })
      if (existing) {
        // deleteMany вместо delete: параллельный тоггл мог уже снять её.
        await prisma.directMessageReaction.deleteMany({ where: { id: existing.id } })
      } else {
        try {
          await prisma.directMessageReaction.create({ data: { messageId, userId: user.userId, emoji } })
        } catch (error) {
          // Двойной клик: вторая вставка упирается в уникальный индекс — реакция уже стоит.
          if ((error as { code?: string }).code !== 'P2002') throw error
        }
      }

      const rows = await prisma.directMessageReaction.findMany({
        where: { messageId },
        select: { emoji: true, userId: true, createdAt: true, user: { select: userCardSelect } },
        orderBy: { createdAt: 'asc' }
      })
      const forSender = summarizeReactions(rows, message.senderId)
      const forRecipient = summarizeReactions(rows, message.recipientId)
      io.to(`user:${message.senderId}`).emit('dm_reactions_updated', { messageId, reactions: forSender })
      io.to(`user:${message.recipientId}`).emit('dm_reactions_updated', { messageId, reactions: forRecipient })
      ack?.({ ok: true, messageId, reactions: summarizeReactions(rows, user.userId) })
    } catch (error) {
      console.error('socket "dm_reaction_toggle":', error)
      fail('Не удалось изменить реакцию')
    }
  })

  // «Печатает…» в личке (эфемерно, ничего не храним).
  on('dm_typing', async (p?: { toUserId?: string; thread?: string }) => {
    const toUserId = p?.toUserId
    if (!toUserId || !(await canContact(user.userId, toUserId))) return
    io.to(`user:${toUserId}`).emit('dm_typing', {
      fromUserId: user.userId,
      name: displayName,
      thread: parseDmThread(p?.thread)
    })
  })
}

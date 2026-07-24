import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { canManageServer, isUserMuted, logAudit } from '../lib/perms'
import { emitToServer } from '../lib/realtime'
import { sendPushToUser } from '../lib/push'
import { resolveRoleMentionTargets } from '../lib/roleMentions'
import { sanitizeAttachment, type Attachment } from '../lib/attachment'
import { userCardSelect } from '../lib/userSelect'
import type { SocketContext } from './context'

interface SendMessagePayload {
  channelId: string
  content: string
  attachment?: Attachment
}

const SPAM_WINDOW_MS = 5000
const spamTracker = new Map<string, number[]>()

// Подметаем анти-спам-счётчики: ключ «user:server» без свежих отметок больше не нужен,
// иначе Map растёт весь аптайм по числу уникальных пар пользователь×сервер.
export function startSpamSweep() {
  const spamSweep = setInterval(() => {
    const now = Date.now()
    for (const [key, ticks] of spamTracker) {
      if (ticks.length === 0 || now - ticks[ticks.length - 1] >= SPAM_WINDOW_MS) spamTracker.delete(key)
    }
  }, 60_000)
  spamSweep.unref()
}

export function registerChannelMessageHandlers({ io, socket, user, displayName, on }: SocketContext) {
  on('join_channel', async (channelId?: string) => {
    if (!channelId) return
    // Подписываемся на канал только если пользователь — участник его сервера (или админ),
    // иначе можно было бы получать new_message чужого сервера, зная id канала.
    const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } })
    if (!channel) return
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member) return
    }
    for (const room of socket.rooms) {
      if (room.startsWith('channel:')) socket.leave(room)
    }
    socket.join(`channel:${channelId}`)
  })

  on('send_message', async (payload: SendMessagePayload) => {
    const content = (payload?.content ?? '').trim()
    const channelId = payload?.channelId
    const attachment = sanitizeAttachment(payload?.attachment, user.userId)
    // Пустой текст допустим, если есть вложение
    if ((!content && !attachment) || !channelId || content.length > 2000) return

    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      include: { server: { select: { onboardingEnabled: true, ownerId: true } } }
    })
    if (!channel) return

    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
    })
    if (!member && !isAdmin(user)) return

    const isServerOwner = channel.server.ownerId === user.userId
    const isMod = isServerOwner || isAdmin(user) || (member && (member.role === 'admin' || member.role === 'moderator'))

    if (channel.isPrivate && !isMod) return
    if (channel.server.onboardingEnabled && member && !member.rulesAccepted && !isServerOwner && !isAdmin(user)) return

    const muteCheck = await isUserMuted(user.userId, channel.serverId)
    if (muteCheck.muted) return

    // Авто-модерация: Защита от спама (rate limit: не более 5 сообщений за 5 секунд)
    const spamKey = `${user.userId}:${channel.serverId}`
    const spamNow = Date.now()
    const userTicks = spamTracker.get(spamKey) || []
    const recentTicks = userTicks.filter(t => spamNow - t < SPAM_WINDOW_MS)
    recentTicks.push(spamNow)
    spamTracker.set(spamKey, recentTicks)

    if (recentTicks.length > 5) {
      // Участник спамит! Автоматически выдаём мут на 5 минут
      const durationMin = 5
      const expiresAt = new Date(spamNow + durationMin * 60 * 1000)

      await prisma.punishment.create({
        data: {
          serverId: channel.serverId,
          userId: user.userId,
          moderatorId: 'system', // Системный мут
          type: 'mute',
          reason: 'Авто-модерация: Спам сообщениями',
          expiresAt
        }
      })

      // Логируем в аудит
      await logAudit(
        channel.serverId,
        'system',
        'System',
        'mute',
        'user',
        user.userId,
        user.username,
        'Auto-Moderation: Spamming messages (5 min mute)'
      ).catch(() => {})

      // Сообщаем всем в комнате
      emitToServer(channel.serverId, 'member_punished', {
        serverId: channel.serverId,
        userId: user.userId,
        type: 'mute',
        expiresAt
      })

      // Отправляем системное сообщение об ошибке пользователю
      socket.emit('error', { message: 'Вы замучены на 5 минут за спам сообщениями.' })
      return
    }

    const message = await prisma.message.create({
      data: {
        content,
        channelId,
        authorId: user.userId,
        attachmentUrl: attachment?.url ?? null,
        attachmentName: attachment?.name ?? null,
        attachmentType: attachment?.type ?? null,
        attachmentSize: attachment?.size ?? null
      },
      include: { author: { select: userCardSelect } }
    })

    io.to(`channel:${channelId}`).emit('new_message', {
      id: message.id,
      content: message.content,
      channelId: message.channelId,
      createdAt: message.createdAt,
      attachmentUrl: message.attachmentUrl,
      attachmentName: message.attachmentName,
      attachmentType: message.attachmentType,
      attachmentSize: message.attachmentSize,
      author: message.author
    })
    // Лёгкое уведомление всем участникам сервера — для индикатора непрочитанного в других каналах
    io.to(`server:${channel.serverId}`).emit('channel_activity', {
      channelId,
      serverId: channel.serverId,
      authorId: user.userId
    })

    // Упоминания: парсим <@userId> из текста и шлём персональное уведомление каждому
    const mentionRe = /<@([a-zA-Z0-9_-]+)>/g
    const mentionedIds = new Set<string>()
    let mentionMatch: RegExpExecArray | null
    while ((mentionMatch = mentionRe.exec(content)) !== null) mentionedIds.add(mentionMatch[1])
    if (mentionedIds.size > 0) {
      const validMembers = await prisma.membership.findMany({
        where: { serverId: channel.serverId, userId: { in: [...mentionedIds] } },
        select: { userId: true }
      })
      for (const mem of validMembers) {
        if (mem.userId === user.userId) continue
        io.to(`user:${mem.userId}`).emit('mention', {
          messageId: message.id,
          channelId,
          serverId: channel.serverId,
          authorName: message.author.displayName || message.author.username,
          content: content.slice(0, 100)
        })
        // Push is device-specific: a foreground desktop session must not suppress
        // the notification on the user's Android devices.
        sendPushToUser(
          mem.userId,
          {
            title: `${message.author.displayName || message.author.username} упомянул вас`,
            body: content.slice(0, 100) || '📎 Вложение',
            data: { type: 'mention', serverId: channel.serverId, channelId }
          },
          'mention'
        ).catch(() => {})
      }
    }

    // Упоминания ролей: парсим <@&roleName> и уведомляем участников с этой ролью
    const roleRe = /<@&([a-zA-Z0-9_-]+)>/g
    const mentionedRoles = new Set<string>()
    let roleMatch: RegExpExecArray | null
    while ((roleMatch = roleRe.exec(content)) !== null) mentionedRoles.add(roleMatch[1])
    if (mentionedRoles.size > 0) {
      const notifyUserIds = await resolveRoleMentionTargets(channel.serverId, channel.server.ownerId, mentionedRoles)

      for (const targetUserId of notifyUserIds) {
        if (targetUserId === user.userId) continue
        // Избегаем повторного уведомления, если пользователь уже упомянут лично
        if (mentionedIds.has(targetUserId)) continue

        io.to(`user:${targetUserId}`).emit('mention', {
          messageId: message.id,
          channelId,
          serverId: channel.serverId,
          authorName: message.author.displayName || message.author.username,
          content: content.slice(0, 100)
        })

        sendPushToUser(
          targetUserId,
          {
            title: `${message.author.displayName || message.author.username} упомянул роль`,
            body: content.slice(0, 100) || '📎 Вложение',
            data: { type: 'mention', serverId: channel.serverId, channelId }
          },
          'mention'
        ).catch(() => {})
      }
    }
  })

  // Удалить сообщение: автор, либо тот, кто управляет сообществом (владелец/админ
  // сообщества или глобальный админ сервиса). Уведомляем всех в канале.
  on('delete_message', async (payload: { messageId?: string }) => {
    const messageId = payload?.messageId
    if (!messageId) return

    const message = await prisma.message.findUnique({
      where: { id: messageId },
      select: { channelId: true, authorId: true, channel: { select: { serverId: true } } }
    })
    if (!message) return
    if (message.authorId !== user.userId && !(await canManageServer(user, message.channel.serverId))) return

    await prisma.message.delete({ where: { id: messageId } })
    io.to(`channel:${message.channelId}`).emit('message_deleted', {
      id: messageId,
      channelId: message.channelId
    })
  })

  // «Печатает…» в канале (эфемерно, ничего не храним).
  // socket.to(room) — всем в канале, КРОМЕ отправителя
  on('typing', (p?: { channelId?: string }) => {
    const channelId = p?.channelId
    if (!channelId) return
    socket.to(`channel:${channelId}`).emit('typing', { channelId, userId: user.userId, name: displayName })
  })
}

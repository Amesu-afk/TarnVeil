import type { Server } from 'socket.io'
import type { Prisma } from '@prisma/client'
import { prisma } from './lib/prisma'
import { verifyToken, isAdmin, type TokenPayload } from './lib/auth'
import { canManageServer, isUserMuted, logAudit } from './lib/perms'
import { setIO, emitToServer } from './lib/realtime'
import { sendPushToUser, pushEnabled } from './lib/push'
import { grantCallAccess } from './lib/callGrants'
import { decryptDM, encryptDM } from './lib/dmCrypto'
import { banActive } from './lib/ban'

interface Attachment {
  url: string
  name: string
  type: string
  size: number
}

interface SendMessagePayload {
  channelId: string
  content: string
  attachment?: Attachment
}

interface DmSendPayload {
  clientId?: string
  replyToId?: string
  recipientId?: string
  content?: string
  attachment?: Attachment
}

interface GroupDmSendPayload {
  clientId?: string
  groupId?: string
  content?: string
  attachment?: Attachment
}

type DmSendAck = (result: { ok: true; message: Record<string, unknown> } | { ok: false; error: string }) => void
type GroupDmSendAck = (result: { ok: true; message: Record<string, unknown> } | { ok: false; error: string }) => void
type DmReactionAck = (
  result:
    | { ok: true; messageId: string; reactions: { emoji: string; count: number; mine: boolean }[] }
    | { ok: false; error: string }
) => void

const DM_REACTION_EMOJIS = new Set(['👍', '❤️', '😂', '😮', '😢', '🔥'])

function summarizeDmReactions(rows: { emoji: string; userId: string }[], viewerId: string) {
  const grouped = new Map<string, { emoji: string; count: number; mine: boolean }>()
  for (const row of rows) {
    const current = grouped.get(row.emoji)
    if (current) {
      current.count += 1
      if (row.userId === viewerId) current.mine = true
    } else {
      grouped.set(row.emoji, { emoji: row.emoji, count: 1, mine: row.userId === viewerId })
    }
  }
  return Array.from(grouped.values())
}

const dmMessageInclude = {
  sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
  recipient: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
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
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
    }
  }
} as const

type DmMessageWithRelations = Prisma.DirectMessageGetPayload<{ include: typeof dmMessageInclude }>

function dmMessageOutput(message: DmMessageWithRelations) {
  const deliveredContent = message.deletedAt
    ? ''
    : message.content.startsWith('e2e:')
      ? message.content
      : decryptDM(message.content)
  const deliveredReply = message.replyTo
    ? {
        ...message.replyTo,
        content: message.replyTo.deletedAt
          ? ''
          : message.replyTo.content.startsWith('e2e:')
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

const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024 // 10 МБ — как лимит загрузки

// Приводим вложение к безопасному виду или отбрасываем (null), если оно невалидно.
// url обязан указывать на наш /uploads/ — произвольным ссылкам не доверяем.
function sanitizeAttachment(a: unknown): Attachment | null {
  if (!a || typeof a !== 'object') return null
  const { url, name, type, size } = a as Record<string, unknown>
  if (typeof url !== 'string' || !url.startsWith('/uploads/')) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size > MAX_ATTACHMENT_SIZE) return null
  return {
    url,
    name: typeof name === 'string' ? name.slice(0, 255) : 'файл',
    type: typeof type === 'string' ? type.slice(0, 100) : 'application/octet-stream',
    size
  }
}

// Кто сейчас онлайн (userId -> данные + число подключений)
const online = new Map<string, { username: string; displayName: string; statusText: string | null; count: number }>()

// Кто в каких голосовых каналах: channelId -> Map<socketId, {userId, username, displayName}>
const voiceRooms = new Map<string, Map<string, { userId: string; username: string; displayName: string }>>()

// Пространственные аудио-комнаты: room("spatial:<serverId>") -> Map<socketId, участник+координаты>.
// Координаты нормированы [0..1] (не зависят от размера холста). Звук участников клиент глушит
// по расстоянию сам (LiveKit setVolume) — сервер лишь синхронизирует позиции.
interface SpatialMember {
  userId: string
  username: string
  name: string
  avatarUrl: string | null
  x: number
  y: number
}
const spatialRooms = new Map<string, Map<string, SpatialMember>>()
function clamp01(n: unknown): number {
  const x = typeof n === 'number' && Number.isFinite(n) ? n : 0.5
  return x < 0 ? 0 : x > 1 ? 1 : x
}

// Ожидающие звонки для тех, кто был офлайн в момент вызова (приложение закрыто).
// Шлём push и держим звонок, пока вызываемый не откроет приложение (доставим incoming_call
// при подключении) или не выйдет таймаут. calleeId -> данные звонка.
interface CallFrom {
  id: string
  username: string
  displayName: string
  avatarUrl: string | null
}
const pendingCalls = new Map<string, { from: CallFrom; room: string; timer: NodeJS.Timeout }>()
const PENDING_CALL_TTL = 45000 // 45с — сколько ждём, пока вызываемый откроет приложение

function presenceList() {
  return Array.from(online.entries()).map(([id, v]) => ({
    id,
    username: v.username,
    displayName: v.displayName,
    statusText: v.statusText
  }))
}

// Состояние голосовых каналов: { channelId: [{socketId, userId, username, displayName}] }
function voiceStateList() {
  const obj: Record<string, { socketId: string; userId: string; username: string; displayName: string }[]> = {}
  for (const [channelId, members] of voiceRooms) {
    obj[channelId] = Array.from(members.entries()).map(([socketId, v]) => ({
      socketId,
      userId: v.userId,
      username: v.username,
      displayName: v.displayName
    }))
  }
  return obj
}

// Имя LiveKit-комнаты для звонка пары (детерминированно — обе стороны вычисляют одинаково)
function dmRoom(a: string, b: string): string {
  return 'dmcall:' + [a, b].sort().join('_')
}

// Дружат ли двое (принятая заявка в любую сторону). Проверка прав для сокет-событий
// (личка, «печатает», звонки) — общаться/звонить можно только друзьям.
async function areFriends(a: string, b: string): Promise<boolean> {
  const fr = await prisma.friendship.findFirst({
    where: {
      status: 'accepted',
      OR: [
        { requesterId: a, addresseeId: b },
        { requesterId: b, addresseeId: a }
      ]
    },
    select: { id: true }
  })
  return !!fr
}

const spamTracker = new Map<string, number[]>()

export function setupSocket(io: Server) {
  setIO(io) // дать REST-роутам возможность слать события через сокет (друзья/личка)

  // Убрать сокет из всех голосовых комнат + уведомить оставшихся (voice_peer_left)
  function removeFromVoice(socketId: string): boolean {
    let changed = false
    for (const [channelId, members] of voiceRooms) {
      if (members.delete(socketId)) {
        changed = true
        if (members.size === 0) voiceRooms.delete(channelId)
      }
    }
    return changed
  }

  // Текущие участники пространственной комнаты (для синхронизации позиций новичку/всем).
  function spatialList(room: string): SpatialMember[] {
    const m = spatialRooms.get(room)
    return m ? Array.from(m.values()) : []
  }
  // Убрать сокет из всех пространственных комнат — вернуть список затронутых комнат (для рассылки).
  function removeFromSpatial(socketId: string): string[] {
    const rooms: string[] = []
    for (const [room, members] of spatialRooms) {
      if (members.delete(socketId)) {
        rooms.push(room)
        if (members.size === 0) spatialRooms.delete(room)
      }
    }
    return rooms
  }

  // Аутентификация сокета: клиент передаёт JWT в handshake.auth.token.
  // Заодно достаём ник для отображения из БД (в токене его нет).
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined
    const user = token ? verifyToken(token) : null
    if (!user) return next(new Error('unauthorized'))
    socket.data.user = user
    const db = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { displayName: true, avatarUrl: true, statusText: true, bannedAt: true, bannedUntil: true }
    })
    if (!db) return next(new Error('unauthorized'))
    // Забаненный не подключается к реальному времени (чат/голос/звонки)
    if (banActive(db)) return next(new Error('banned'))
    socket.data.displayName = db?.displayName || user.username
    socket.data.avatarUrl = db?.avatarUrl ?? null
    socket.data.statusText = db?.statusText ?? null
    next()
  })

  io.on('connection', (socket) => {
    const user = socket.data.user as TokenPayload
    const displayName = (socket.data.displayName as string) || user.username

    // Безопасная регистрация обработчиков:
    // 1) кривой payload (событие без данных → деструктуризация undefined) или ошибка в БД
    //    не должны ронять процесс — по умолчанию исключение в обработчике socket.io уходит
    //    в uncaughtException; ловим и синхронные ошибки, и отклонённые промисы;
    // 2) анти-флуд: не больше EV_LIMIT событий в секунду на сокет (кроме disconnect — его
    //    обработчик чистит presence/voice, терять его нельзя).
    const EV_LIMIT = 50
    let evCount = 0
    let evWindow = Date.now()
    const on = (event: string, handler: (...args: any[]) => unknown) => {
      socket.on(event, (...args: any[]) => {
        if (event !== 'disconnect') {
          const now = Date.now()
          if (now - evWindow >= 1000) {
            evWindow = now
            evCount = 0
          }
          if (++evCount > EV_LIMIT) return // тихо отбрасываем флуд
        }
        try {
          const r = handler(...args)
          if (r instanceof Promise) r.catch((e) => console.error(`socket "${event}":`, e))
        } catch (e) {
          console.error(`socket "${event}":`, e)
        }
      })
    }

    // Персональная комната — для личных событий (личка, заявки в друзья)
    socket.join(`user:${user.userId}`)
    // Комнаты серверов — для уведомлений о новых сообщениях в каналах (индикатор непрочитанного)
    prisma.membership
      .findMany({ where: { userId: user.userId }, select: { serverId: true } })
      .then((ms) => ms.forEach((m) => socket.join(`server:${m.serverId}`)))
      .catch(() => {})

    const entry = online.get(user.userId)
    if (entry) entry.count++
    else
      online.set(user.userId, {
        username: user.username,
        displayName,
        statusText: (socket.data.statusText as string | null) ?? null,
        count: 1
      })
    io.emit('presence', presenceList())
    socket.emit('voice_state', voiceStateList())

    // Кастомный статус: сохраняем в БД + обновляем presence живьём для всех
    on('set_status', async ({ text }: { text?: string }) => {
      const status = (text || '').trim().slice(0, 80) || null
      socket.data.statusText = status
      const e = online.get(user.userId)
      if (e) e.statusText = status
      await prisma.user.update({ where: { id: user.userId }, data: { statusText: status } }).catch(() => {})
      io.emit('presence', presenceList())
    })

    console.log(`🔌 ${user.username} подключился (${socket.id})`)

    // Если на нас «висит» звонок (звонили push-ом, пока приложение было закрыто) —
    // доставляем входящий звонок сейчас, когда соединение установлено.
    const pending = pendingCalls.get(user.userId)
    if (pending) {
      clearTimeout(pending.timer)
      pendingCalls.delete(user.userId)
      if (online.has(pending.from.id)) socket.emit('incoming_call', { from: pending.from, room: pending.room })
    }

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
      const attachment = sanitizeAttachment(payload?.attachment)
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
      const recentTicks = userTicks.filter(t => spamNow - t < 5000)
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
        include: { author: { select: { id: true, username: true, displayName: true, avatarUrl: true} } }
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
          // Отправка пуш-уведомления (если получатель оффлайн)
          if (!online.has(mem.userId)) {
            sendPushToUser(
              mem.userId,
              {
                title: `${message.author.displayName || message.author.username} упомянул вас`,
                body: content.slice(0, 100) || '📎 Вложение',
                data: { type: 'mention', serverId: channel.serverId, channelId }
              },
              'messages'
            ).catch(() => {})
          }
        }
      }

      // Упоминания ролей: парсим <@&roleName> и уведомляем участников с этой ролью
      const roleRe = /<@&([a-zA-Z0-9_-]+)>/g
      const mentionedRoles = new Set<string>()
      let roleMatch: RegExpExecArray | null
      while ((roleMatch = roleRe.exec(content)) !== null) mentionedRoles.add(roleMatch[1])
      if (mentionedRoles.size > 0) {
        const rolesList = [...mentionedRoles]
        const rolesToQuery = rolesList.filter(r => r === 'admin' || r === 'moderator' || r === 'member')
        
        const conds: any[] = []
        if (rolesToQuery.length > 0) {
          conds.push({ role: { in: rolesToQuery } })
        }
        
        const roleMembers = await prisma.membership.findMany({
          where: {
            serverId: channel.serverId,
            OR: conds.length > 0 ? conds : undefined
          },
          select: { userId: true }
        })
        
        const notifyUserIds = new Set<string>(roleMembers.map(m => m.userId))
        if (mentionedRoles.has('owner')) {
          notifyUserIds.add(channel.server.ownerId)
        }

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

          // Отправка пуш-уведомления (если получатель оффлайн)
          if (!online.has(targetUserId)) {
            sendPushToUser(
              targetUserId,
              {
                title: `${message.author.displayName || message.author.username} упомянул роль`,
                body: content.slice(0, 100) || '📎 Вложение',
                data: { type: 'mention', serverId: channel.serverId, channelId }
              },
              'messages'
            ).catch(() => {})
          }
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

    // Личное сообщение (текст или вложение). Только между друзьями. Эхо отправителю — как new_message в каналах.
    on('dm_send', async (payload: DmSendPayload, ack?: DmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const content = (payload?.content ?? '').trim()
        const recipientId = payload?.recipientId
        const attachment = sanitizeAttachment(payload?.attachment)
        const clientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : ''
        const replyToId = typeof payload?.replyToId === 'string' ? payload.replyToId.trim() : ''
        if (clientId && !/^[A-Za-z0-9:_-]{8,80}$/.test(clientId)) return fail('Некорректный идентификатор сообщения')
        if (replyToId && !/^[A-Za-z0-9_-]{8,80}$/.test(replyToId)) return fail('Некорректная ссылка на сообщение')
      // E2E-сообщение: клиент уже зашифровал текст (префикс e2e:) — сервер видит только шифроблоб,
      // прочитать не может. Такой блоб длиннее открытого текста, поэтому лимит для него выше,
      // и серверный at-rest к нему НЕ применяем (хранить и слать как есть — клиент расшифрует).
      const isE2E = content.startsWith('e2e:')
      const maxLen = isE2E ? 8000 : 2000
      // Пустой текст допустим, если есть вложение
        if ((!content && !attachment) || !recipientId || content.length > maxLen || recipientId === user.userId)
          return fail('Некорректное сообщение')

        if (!(await areFriends(user.userId, recipientId))) return fail('Личные сообщения доступны только друзьям')

        const existing = clientId
          ? await prisma.directMessage.findUnique({
              where: { senderId_clientId: { senderId: user.userId, clientId } },
              include: dmMessageInclude
            })
          : null
        if (existing && existing.recipientId !== recipientId) return fail('Идентификатор сообщения уже использован')

        if (!existing && replyToId) {
          const original = await prisma.directMessage.findUnique({
            where: { id: replyToId },
            select: { senderId: true, recipientId: true }
          })
          const sameConversation =
            original &&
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
      // Push получателю — только если он сейчас не онлайн (в приложении и так увидит через сокет)
          if (!online.has(recipientId)) {
            sendPushToUser(
              recipientId,
              {
                title: displayName,
                // E2E-текст серверу недоступен — шлём обезличенное уведомление (без содержимого)
                body: isE2E ? '🔒 Новое сообщение' : content || '📎 Вложение',
                data: { type: 'dm', fromUserId: user.userId }
              },
              'messages'
            )
          }
        }
        ack?.({ ok: true, message: out })
      } catch (error) {
        console.error('socket "dm_send":', error)
        fail('Не удалось сохранить сообщение')
      }
    })

    on('dm_edit', async (payload: { messageId?: string; content?: string }, ack?: DmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const messageId = typeof payload?.messageId === 'string' ? payload.messageId : ''
        const content = (payload?.content ?? '').trim()
        const isE2E = content.startsWith('e2e:')
        const maxLen = isE2E ? 8000 : 2000
        if (!messageId || !content || content.length > maxLen) return fail('Некорректный текст сообщения')

        const current = await prisma.directMessage.findUnique({ where: { id: messageId } })
        if (!current) return fail('Сообщение не найдено')
        if (current.senderId !== user.userId) return fail('Можно изменять только свои сообщения')
        if (current.deletedAt) return fail('Удалённое сообщение нельзя изменить')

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

    on('dm_delete', async (payload: { messageId?: string }, ack?: DmSendAck) => {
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
    on(
      'dm_reaction_toggle',
      async (payload: { messageId?: string; emoji?: string }, ack?: DmReactionAck) => {
        const fail = (error: string) => ack?.({ ok: false, error })
        try {
          const messageId = typeof payload?.messageId === 'string' ? payload.messageId.trim() : ''
          const emoji = typeof payload?.emoji === 'string' ? payload.emoji.trim() : ''
          if (!messageId || !DM_REACTION_EMOJIS.has(emoji)) return fail('Недоступная реакция')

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
            await prisma.directMessageReaction.delete({ where: { id: existing.id } })
          } else {
            await prisma.directMessageReaction.create({ data: { messageId, userId: user.userId, emoji } })
          }

          const rows = await prisma.directMessageReaction.findMany({
            where: { messageId },
            select: { emoji: true, userId: true },
            orderBy: { createdAt: 'asc' }
          })
          const forSender = summarizeDmReactions(rows, message.senderId)
          const forRecipient = summarizeDmReactions(rows, message.recipientId)
          io.to(`user:${message.senderId}`).emit('dm_reactions_updated', { messageId, reactions: forSender })
          io.to(`user:${message.recipientId}`).emit('dm_reactions_updated', { messageId, reactions: forRecipient })
          ack?.({ ok: true, messageId, reactions: summarizeDmReactions(rows, user.userId) })
        } catch (error) {
          console.error('socket "dm_reaction_toggle":', error)
          fail('Не удалось изменить реакцию')
        }
      }
    )

    // Сообщение в малом групповом диалоге. Содержимое защищаем at-rest;
    // полноценное групповое E2EE потребует отдельного управления ключами группы.
    on('group_dm_send', async (payload: GroupDmSendPayload, ack?: GroupDmSendAck) => {
      const fail = (error: string) => ack?.({ ok: false, error })
      try {
        const groupId = typeof payload?.groupId === 'string' ? payload.groupId.trim() : ''
        const content = (payload?.content ?? '').trim()
        const attachment = sanitizeAttachment(payload?.attachment)
        const clientId = typeof payload?.clientId === 'string' ? payload.clientId.trim() : ''
        if (!groupId || (!content && !attachment) || content.length > 2000)
          return fail('Некорректное сообщение')
        if (clientId && !/^[A-Za-z0-9:_-]{8,80}$/.test(clientId))
          return fail('Некорректный идентификатор сообщения')

        const group = await prisma.groupDm.findUnique({
          where: { id: groupId },
          select: { members: { select: { userId: true } } }
        })
        if (!group || !group.members.some((member) => member.userId === user.userId))
          return fail('Нет доступа к группе')

        const existing = clientId
          ? await prisma.groupDmMessage.findUnique({
              where: { senderId_clientId: { senderId: user.userId, clientId } },
              include: { sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } } }
            })
          : null
        if (existing && existing.groupId !== groupId) return fail('Идентификатор сообщения уже использован')

        const message =
          existing ??
          (await prisma.$transaction(async (tx) => {
            const created = await tx.groupDmMessage.create({
              data: {
                clientId: clientId || null,
                groupId,
                senderId: user.userId,
                content: encryptDM(content),
                attachmentUrl: attachment?.url ?? null,
                attachmentName: attachment?.name ?? null,
                attachmentType: attachment?.type ?? null,
                attachmentSize: attachment?.size ?? null
              },
              include: { sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } } }
            })
            await tx.groupDm.update({ where: { id: groupId }, data: { updatedAt: new Date() } })
            return created
          }))
        const out = {
          ...message,
          content: decryptDM(message.content)
        }
        for (const member of group.members) io.to(`user:${member.userId}`).emit('group_dm_message', out)
        ack?.({ ok: true, message: out })
      } catch (error) {
        console.error('socket "group_dm_send":', error)
        fail('Не удалось отправить сообщение')
      }
    })

    // --- «Печатает…» (эфемерно, ничего не храним) ---
    on('typing', (p?: { channelId?: string }) => {
      const channelId = p?.channelId
      if (!channelId) return
      // socket.to(room) — всем в канале, КРОМЕ отправителя
      socket.to(`channel:${channelId}`).emit('typing', { channelId, userId: user.userId, name: displayName })
    })
    on('dm_typing', async (p?: { toUserId?: string }) => {
      const toUserId = p?.toUserId
      if (!toUserId || !(await areFriends(user.userId, toUserId))) return
      io.to(`user:${toUserId}`).emit('dm_typing', { fromUserId: user.userId, name: displayName })
    })

    // --- Звонки 1-на-1 (голос). Сигналинг-реле; медиа — в LiveKit-комнате dmcall:* ---
    on('call_invite', async (p?: { toUserId?: string; room?: string }) => {
      const toUserId = p?.toUserId
      const existingRoom = p?.room
      if (!toUserId || toUserId === user.userId) return
      if (!(await areFriends(user.userId, toUserId))) return // звать можно только своих друзей
      // Если приглашающий уже в звонке — зовём в ТУ ЖЕ комнату (групповой звонок),
      // иначе создаём комнату пары. Любой участник может добавлять своих друзей.
      const room =
        existingRoom && existingRoom.startsWith('dmcall:') ? existingRoom : dmRoom(user.userId, toUserId)
      // Разрешаем обеим сторонам взять LiveKit-токен на эту комнату (см. callGrants):
      // приглашённого может не быть в имени комнаты при групповом звонке.
      grantCallAccess(room, user.userId)
      grantCallAccess(room, toUserId)
      const from: CallFrom = {
        id: user.userId,
        username: user.username,
        displayName,
        avatarUrl: socket.data.avatarUrl ?? null
      }
      if (!online.has(toUserId)) {
        // Вызываемый офлайн (приложение закрыто). Без Firebase — как раньше, «не в сети».
        // С push — шлём уведомление и держим звонок, пока он не откроет приложение.
        if (!pushEnabled()) {
          socket.emit('call_unavailable', { toUserId })
          return
        }
        const prev = pendingCalls.get(toUserId)
        if (prev) clearTimeout(prev.timer)
        const timer = setTimeout(() => {
          pendingCalls.delete(toUserId)
          io.to(`user:${user.userId}`).emit('call_unavailable', { toUserId })
        }, PENDING_CALL_TTL)
        pendingCalls.set(toUserId, { from, room, timer })
        sendPushToUser(
          toUserId,
          { title: 'Входящий звонок', body: `${displayName} звонит вам`, data: { type: 'call', fromUserId: user.userId, room } },
          'calls'
        )
        socket.emit('call_ringing', { toUserId, room })
        return
      }
      io.to(`user:${toUserId}`).emit('incoming_call', { from, room })
      socket.emit('call_ringing', { toUserId, room })
    })
    on('call_accept', async (p?: { toUserId?: string }) => {
      const toUserId = p?.toUserId
      if (!toUserId || !(await areFriends(user.userId, toUserId))) return
      io.to(`user:${toUserId}`).emit('call_accepted', { from: user.userId, room: dmRoom(user.userId, toUserId) })
    })
    on('call_decline', async (p?: { toUserId?: string }) => {
      const toUserId = p?.toUserId
      if (!toUserId || !(await areFriends(user.userId, toUserId))) return
      io.to(`user:${toUserId}`).emit('call_declined', { from: user.userId })
    })
    on('call_cancel', async (p?: { toUserId?: string }) => {
      const toUserId = p?.toUserId
      if (!toUserId || !(await areFriends(user.userId, toUserId))) return
      const pc = pendingCalls.get(toUserId)
      if (pc) {
        clearTimeout(pc.timer)
        pendingCalls.delete(toUserId)
      }
      io.to(`user:${toUserId}`).emit('call_canceled', { from: user.userId })
    })
    on('call_end', async (p?: { toUserId?: string }) => {
      const toUserId = p?.toUserId
      if (!toUserId || !(await areFriends(user.userId, toUserId))) return
      io.to(`user:${toUserId}`).emit('call_ended', { from: user.userId })
    })

    // --- Голос ---
    on('voice_join', async (channelId?: string) => {
      if (!channelId) return
      // Встать в голосовой канал может только участник его сервера (или админ).
      const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } })
      if (!channel) return
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
        })
        if (!member) return
      }
      removeFromVoice(socket.id) // выйти из предыдущего голосового канала
      if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map())
      voiceRooms.get(channelId)!.set(socket.id, { userId: user.userId, username: user.username, displayName })
      io.emit('voice_state', voiceStateList())
    })

    on('voice_leave', () => {
      if (removeFromVoice(socket.id)) io.emit('voice_state', voiceStateList())
    })

    // --- Пространственная аудио-комната ---
    // Вход: room = "spatial:<serverId>", участник только сообщества (или админ). Шлём всем в
    // комнате полный список позиций (spatial_state), новичок попадает в общую картину.
    on('spatial_join', async (p?: { room?: string; x?: number; y?: number }) => {
      const room = p?.room
      if (!room || !room.startsWith('spatial:')) return
      const serverId = room.slice('spatial:'.length)
      if (!serverId) return
      if (!isAdmin(user)) {
        const member = await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId } }
        })
        if (!member) return
      }
      // выйти из предыдущей пространственной комнаты (одна за раз)
      for (const r of removeFromSpatial(socket.id)) {
        socket.leave(`spatialroom:${r}`)
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }
      const me: SpatialMember = {
        userId: user.userId,
        username: user.username,
        name: displayName,
        avatarUrl: (socket.data.avatarUrl as string | null) ?? null,
        x: clamp01(p?.x),
        y: clamp01(p?.y)
      }
      if (!spatialRooms.has(room)) spatialRooms.set(room, new Map())
      spatialRooms.get(room)!.set(socket.id, me)
      socket.data.spatialRoom = room
      socket.join(`spatialroom:${room}`)
      io.to(`spatialroom:${room}`).emit('spatial_state', { room, peers: spatialList(room) })
    })

    // Движение: обновляем свою позицию и шлём остальным лёгкое spatial_moved (без полного списка).
    on('spatial_move', (p?: { x?: number; y?: number }) => {
      const room = socket.data.spatialRoom as string | undefined
      if (!room) return
      const me = spatialRooms.get(room)?.get(socket.id)
      if (!me) return
      me.x = clamp01(p?.x)
      me.y = clamp01(p?.y)
      socket.to(`spatialroom:${room}`).emit('spatial_moved', { userId: user.userId, x: me.x, y: me.y })
    })

    on('spatial_leave', () => {
      for (const r of removeFromSpatial(socket.id)) {
        socket.leave(`spatialroom:${r}`)
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }
      socket.data.spatialRoom = undefined
    })

    // Реакция-эмодзи: всплывает над аватаром у всех в комнате (эфемерно, ничего не храним).
    on('spatial_react', (p?: { emoji?: string }) => {
      const room = socket.data.spatialRoom as string | undefined
      if (!room) return
      const emoji = typeof p?.emoji === 'string' ? p.emoji.slice(0, 8) : ''
      if (!emoji) return
      socket.to(`spatialroom:${room}`).emit('spatial_reaction', { userId: user.userId, emoji })
    })

    on('disconnect', () => {
      const e = online.get(user.userId)
      if (e) {
        e.count--
        if (e.count <= 0) {
          online.delete(user.userId)
          // запоминаем «последний раз в сети»
          prisma.user.update({ where: { id: user.userId }, data: { lastSeenAt: new Date() } }).catch(() => {})
        }
      }
      io.emit('presence', presenceList())

      if (removeFromVoice(socket.id)) io.emit('voice_state', voiceStateList())
      for (const r of removeFromSpatial(socket.id)) {
        io.to(`spatialroom:${r}`).emit('spatial_left', { userId: user.userId })
      }

      console.log(`❌ ${user.username} отключился`)
    })
  })
}

import type { Server } from 'socket.io'
import { prisma } from './lib/prisma'
import { verifyToken, isAdmin, type TokenPayload } from './lib/auth'
import { setIO } from './lib/realtime'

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

// Кто сейчас онлайн (userId -> число подключений)
const online = new Map<string, { username: string; count: number }>()

// Кто в каких голосовых каналах: channelId -> Map<socketId, {userId, username}>
const voiceRooms = new Map<string, Map<string, { userId: string; username: string }>>()

function presenceList() {
  return Array.from(online.entries()).map(([id, v]) => ({ id, username: v.username }))
}

// Состояние голосовых каналов: { channelId: [{socketId, userId, username}] }
function voiceStateList() {
  const obj: Record<string, { socketId: string; userId: string; username: string }[]> = {}
  for (const [channelId, members] of voiceRooms) {
    obj[channelId] = Array.from(members.entries()).map(([socketId, v]) => ({
      socketId,
      userId: v.userId,
      username: v.username
    }))
  }
  return obj
}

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

  // Аутентификация сокета: клиент передаёт JWT в handshake.auth.token.
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined
    const user = token ? verifyToken(token) : null
    if (!user) return next(new Error('unauthorized'))
    socket.data.user = user
    next()
  })

  io.on('connection', (socket) => {
    const user = socket.data.user as TokenPayload

    // Персональная комната — для личных событий (личка, заявки в друзья)
    socket.join(`user:${user.userId}`)

    const entry = online.get(user.userId)
    if (entry) entry.count++
    else online.set(user.userId, { username: user.username, count: 1 })
    io.emit('presence', presenceList())
    socket.emit('voice_state', voiceStateList())

    console.log(`🔌 ${user.username} подключился (${socket.id})`)

    socket.on('join_channel', (channelId: string) => {
      for (const room of socket.rooms) {
        if (room.startsWith('channel:')) socket.leave(room)
      }
      socket.join(`channel:${channelId}`)
    })

    socket.on('send_message', async (payload: SendMessagePayload) => {
      const content = (payload?.content ?? '').trim()
      const channelId = payload?.channelId
      const attachment = sanitizeAttachment(payload?.attachment)
      // Пустой текст допустим, если есть вложение
      if ((!content && !attachment) || !channelId || content.length > 2000) return

      const channel = await prisma.channel.findUnique({
        where: { id: channelId },
        select: { serverId: true }
      })
      if (!channel) return

      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member && !isAdmin(user)) return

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
        include: { author: { select: { id: true, username: true } } }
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
    })

    // Удалить сообщение: свой автор или админ. Уведомляем всех в канале.
    socket.on('delete_message', async (payload: { messageId?: string }) => {
      const messageId = payload?.messageId
      if (!messageId) return

      const message = await prisma.message.findUnique({
        where: { id: messageId },
        select: { channelId: true, authorId: true }
      })
      if (!message) return
      if (message.authorId !== user.userId && !isAdmin(user)) return

      await prisma.message.delete({ where: { id: messageId } })
      io.to(`channel:${message.channelId}`).emit('message_deleted', {
        id: messageId,
        channelId: message.channelId
      })
    })

    // Личное сообщение (текст). Только между друзьями. Эхо отправителю — как new_message в каналах.
    socket.on('dm_send', async (payload: { recipientId?: string; content?: string }) => {
      const content = (payload?.content ?? '').trim()
      const recipientId = payload?.recipientId
      if (!content || !recipientId || content.length > 2000 || recipientId === user.userId) return

      const friendship = await prisma.friendship.findFirst({
        where: {
          status: 'accepted',
          OR: [
            { requesterId: user.userId, addresseeId: recipientId },
            { requesterId: recipientId, addresseeId: user.userId }
          ]
        },
        select: { id: true }
      })
      if (!friendship) return

      const message = await prisma.directMessage.create({
        data: { senderId: user.userId, recipientId, content },
        include: { sender: { select: { id: true, username: true } } }
      })
      const out = {
        id: message.id,
        content: message.content,
        createdAt: message.createdAt,
        senderId: message.senderId,
        recipientId: message.recipientId,
        sender: message.sender
      }
      io.to(`user:${recipientId}`).emit('dm_message', out)
      io.to(`user:${user.userId}`).emit('dm_message', out)
    })

    // --- Голос ---
    socket.on('voice_join', (channelId: string) => {
      removeFromVoice(socket.id) // выйти из предыдущего голосового канала
      if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map())
      voiceRooms.get(channelId)!.set(socket.id, { userId: user.userId, username: user.username })
      io.emit('voice_state', voiceStateList())
    })

    socket.on('voice_leave', () => {
      if (removeFromVoice(socket.id)) io.emit('voice_state', voiceStateList())
    })

    socket.on('disconnect', () => {
      const e = online.get(user.userId)
      if (e) {
        e.count--
        if (e.count <= 0) online.delete(user.userId)
      }
      io.emit('presence', presenceList())

      if (removeFromVoice(socket.id)) io.emit('voice_state', voiceStateList())

      console.log(`❌ ${user.username} отключился`)
    })
  })
}

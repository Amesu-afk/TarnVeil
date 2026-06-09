import type { Server } from 'socket.io'
import { prisma } from './lib/prisma'
import { verifyToken, type TokenPayload } from './lib/auth'

interface SendMessagePayload {
  channelId: string
  content: string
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
  // Убрать сокет из всех голосовых комнат + уведомить оставшихся (voice_peer_left)
  function removeFromVoice(socketId: string): boolean {
    let changed = false
    for (const [channelId, members] of voiceRooms) {
      if (members.delete(socketId)) {
        changed = true
        for (const otherId of members.keys()) {
          io.to(otherId).emit('voice_peer_left', { socketId })
        }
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
      if (!content || !channelId || content.length > 2000) return

      const channel = await prisma.channel.findUnique({
        where: { id: channelId },
        select: { serverId: true }
      })
      if (!channel) return

      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member) return

      const message = await prisma.message.create({
        data: { content, channelId, authorId: user.userId },
        include: { author: { select: { id: true, username: true } } }
      })

      io.to(`channel:${channelId}`).emit('new_message', {
        id: message.id,
        content: message.content,
        channelId: message.channelId,
        createdAt: message.createdAt,
        author: message.author
      })
    })

    // --- Голос ---
    socket.on('voice_join', (channelId: string) => {
      removeFromVoice(socket.id) // выйти из предыдущего голосового канала (с уведомлением)
      if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map())
      const room = voiceRooms.get(channelId)!

      // Список тех, кто УЖЕ в канале — новичок будет звонить им
      const existing = Array.from(room.keys()).filter((id) => id !== socket.id)
      room.set(socket.id, { userId: user.userId, username: user.username })

      socket.emit('voice_peers', existing)
      io.emit('voice_state', voiceStateList())
    })

    socket.on('voice_leave', () => {
      if (removeFromVoice(socket.id)) io.emit('voice_state', voiceStateList())
    })

    // Relay сигналинга WebRTC: пересылаем data конкретному получателю (to = socketId)
    socket.on('webrtc_signal', (payload: { to: string; data: unknown }) => {
      if (payload?.to) {
        io.to(payload.to).emit('webrtc_signal', { from: socket.id, data: payload.data })
      }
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

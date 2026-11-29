import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { grantMediaPresence } from '../lib/mediaPresence'
import { isUserMuted } from '../lib/perms'
import { mediaRoomParticipantLimit } from '../lib/tarnmediaAdmin'
import { endActiveCallsForSocket } from './calls'
import type { SocketContext } from './context'
import {
  broadcastVoiceState,
  clamp01,
  ejectUserFromVoiceAndSpatial,
  removeFromSpatial,
  removeFromVoice,
  spatialList,
  spatialRooms,
  type SpatialMember
} from './mediaRooms'

// Вход: room = "spatial:<serverId>", участник только сообщества (или админ). Шлём всем в
// комнате полный список позиций (spatial_state), новичок попадает в общую картину.
export function registerSpatialHandlers(context: SocketContext) {
  const { io, socket, user, displayName, on } = context
  on('spatial_join', async (
    p?: { room?: string; x?: number; y?: number },
    acknowledge?: (result: { ok: true } | { ok: false; error: string }) => void
  ) => {
    const reject = (error: string) => acknowledge?.({ ok: false, error })
    const room = p?.room
    if (!room || !room.startsWith('spatial:')) return reject('Некорректная пространственная комната')
    const serverId = room.slice('spatial:'.length)
    if (!serverId) return reject('Некорректная пространственная комната')
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId } }
      })
      if (!member) return reject('Нет доступа к этой комнате')
    }
    // То же правило, что и в voice_join: мут сообщества закрывает и пространственную комнату.
    if ((await isUserMuted(user.userId, serverId)).muted) return reject('Вас заглушили в этом сообществе')

    const limit = await mediaRoomParticipantLimit()
    if (socket.disconnected) return
    if (!spatialRooms.has(room)) spatialRooms.set(room, new Map())
    const sRoom = spatialRooms.get(room)!
    const existing = sRoom.get(socket.id)
    if (existing) {
      existing.x = clamp01(p?.x)
      existing.y = clamp01(p?.y)
      grantMediaPresence(room, user.userId, socket.id)
      acknowledge?.({ ok: true })
      io.to(`spatialroom:${room}`).emit('spatial_state', { room, peers: spatialList(room) })
      return
    }

    const replaceable = Array.from(sRoom.values()).filter((member) => member.userId === user.userId).length
    if (sRoom.size - replaceable >= limit) {
      return reject('Комната заполнена')
    }
    endActiveCallsForSocket(context)
    const ejected = ejectUserFromVoiceAndSpatial(io, user.userId, socket.id)
    if (removeFromVoice(socket.id)) broadcastVoiceState(io)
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
    sRoom.set(socket.id, me)
    grantMediaPresence(room, user.userId, socket.id)
    socket.data.spatialRoom = room
    socket.join(`spatialroom:${room}`)
    acknowledge?.({ ok: true })
    io.to(`spatialroom:${room}`).emit('spatial_state', { room, peers: spatialList(room) })
    if (ejected) {
      broadcastVoiceState(io)
    }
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
}

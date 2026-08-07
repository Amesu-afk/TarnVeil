import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { grantMediaPresence } from '../lib/mediaPresence'
import { endActiveCallsForSocket } from './calls'
import type { SocketContext } from './context'
import {
  broadcastVoiceState,
  ejectUserFromVoiceAndSpatial,
  removeFromSpatial,
  removeFromVoice,
  voiceRooms
} from './mediaRooms'

export function registerVoiceHandlers(context: SocketContext) {
  const { io, socket, user, displayName, on } = context
  on('voice_join', async (
    channelId?: string,
    acknowledge?: (result: { ok: true } | { ok: false; error: string }) => void
  ) => {
    const reject = (error: string) => acknowledge?.({ ok: false, error })
    if (!channelId) return reject('Не указана голосовая комната')
    // Встать в голосовой канал может только участник его сервера (или админ).
    // Защита: проверяем также тип канала (должен быть 'voice')
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true, type: true }
    })
    if (!channel || channel.type !== 'voice') return reject('Голосовая комната не найдена')
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member) return reject('Нет доступа к этой голосовой комнате')
    }
    // Вход в голосовую комнату завершает личный звонок: один микрофон — одна комната.
    endActiveCallsForSocket(context)
    if (voiceRooms.get(channelId)?.has(socket.id)) {
      grantMediaPresence(channelId, user.userId, socket.id)
      acknowledge?.({ ok: true })
      return
    }
    ejectUserFromVoiceAndSpatial(io, user.userId, socket.id)
    removeFromVoice(socket.id)
    for (const previousRoom of removeFromSpatial(socket.id)) {
      socket.leave(`spatialroom:${previousRoom}`)
      io.to(`spatialroom:${previousRoom}`).emit('spatial_left', { userId: user.userId })
    }
    socket.data.spatialRoom = undefined
    if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map())
    voiceRooms.get(channelId)!.set(socket.id, { userId: user.userId, username: user.username, displayName })
    grantMediaPresence(channelId, user.userId, socket.id)
    acknowledge?.({ ok: true })
    broadcastVoiceState(io)
  })

  on('voice_leave', () => {
    if (removeFromVoice(socket.id)) broadcastVoiceState(io)
  })
}

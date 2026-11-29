import { authorizeChannelAccess } from '../lib/channelAccess'
import { grantMediaPresence } from '../lib/mediaPresence'
import { isUserMuted } from '../lib/perms'
import { mediaRoomParticipantLimit } from '../lib/tarnmediaAdmin'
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
    // Доступ к публичному/приватному голосовому каналу и тип канала проверяются
    // до выдачи media presence. Узнанный ID приватной комнаты ничего не доказывает.
    const access = await authorizeChannelAccess(channelId, user)
    if (!access.ok) return reject(access.error)
    if (access.type !== 'voice') return reject('Голосовая комната не найдена')
    // Мут сообщества распространяется и на голос: замученный не заходит ни в одну
    // голосовую комнату (вход во время активного мута отклоняется здесь, уже сидящий
    // выселяется роутом мута). Иначе «заглушить» означало бы «нельзя писать в форум».
    if ((await isUserMuted(user.userId, access.serverId)).muted) return reject('Вас заглушили в этом сообществе')
    if (voiceRooms.get(channelId)?.has(socket.id)) {
      grantMediaPresence(channelId, user.userId, socket.id)
      acknowledge?.({ ok: true })
      return
    }
    const limit = await mediaRoomParticipantLimit()
    if (socket.disconnected) return
    const room = voiceRooms.get(channelId)
    const replaceable = Array.from(room?.values() ?? []).filter(m => m.userId === user.userId).length
    if ((room?.size ?? 0) - replaceable >= limit) return reject('Комната заполнена')
    // Только успешный вход завершает прежний звонок и освобождает другую комнату.
    endActiveCallsForSocket(context)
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

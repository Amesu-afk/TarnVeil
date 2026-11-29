import type { Server, Socket } from 'socket.io'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { resolveChannelAccess, type ChannelAccessUser } from '../lib/channelAccess'
import { hasMediaPresence, revokeMediaPresence } from '../lib/mediaPresence'
import { removeUserFromMediaRoom } from '../lib/mediaAdmin'

// Голосовые каналы и пространственные комнаты держат состояние вместе не по недосмотру:
// у них общий инвариант — один пользователь не может быть одновременно и там, и там,
// поэтому вход в любую из них выселяет его из другой (ejectUserFromVoiceAndSpatial).
// Разведи это по двум модулям — и они станут импортировать друг друга по кругу.
// Здесь только состояние и выселение; сами обработчики — в voice.ts и spatial.ts.

// Кто в каких голосовых каналах: channelId -> Map<socketId, {userId, username, displayName}>
export const voiceRooms = new Map<string, Map<string, { userId: string; username: string; displayName: string }>>()

// Пространственные аудио-комнаты: room("spatial:<serverId>") -> Map<socketId, участник+координаты>.
// Координаты нормированы [0..1] (не зависят от размера холста). Звук участников клиент глушит
// по расстоянию сам (через локальное управление громкостью) — сервер лишь синхронизирует позиции.
export interface SpatialMember {
  userId: string
  username: string
  name: string
  avatarUrl: string | null
  x: number
  y: number
}
export const spatialRooms = new Map<string, Map<string, SpatialMember>>()

export function clamp01(n: unknown): number {
  const x = typeof n === 'number' && Number.isFinite(n) ? n : 0.5
  return x < 0 ? 0 : x > 1 ? 1 : x
}

export interface VoiceParticipant {
  socketId: string
  userId: string
  username: string
  displayName: string
}

export interface VoiceChannelSnapshot {
  id: string
  serverId: string
  type: string
  isPrivate: boolean
  ownerId: string
}

export interface VoiceStateSnapshot {
  channels: Map<string, VoiceChannelSnapshot>
  // serverId -> userId -> Membership.role. Владелец вычисляется из Server.ownerId.
  serverMembers: Map<string, Map<string, string>>
}

export type VoiceState = Record<string, VoiceParticipant[]>

// Снимок уже содержит владельца, приватность и роли всех участников активных
// серверов. Поэтому фильтрация каждого сокета — только работа в памяти, без N+1.
export function voiceStateForSocket(sUser: ChannelAccessUser, snapshot: VoiceStateSnapshot): VoiceState {
  const obj: VoiceState = {}
  for (const [channelId, members] of voiceRooms) {
    const channel = snapshot.channels.get(channelId)
    if (!channel || channel.type !== 'voice') continue
    const membershipRole = snapshot.serverMembers.get(channel.serverId)?.get(sUser.userId) ?? null
    const access = resolveChannelAccess(sUser, channel, membershipRole)
    if (!access.ok) continue
    obj[channelId] = Array.from(members.entries()).map(([socketId, v]) => ({
      socketId,
      userId: v.userId,
      username: v.username,
      displayName: v.displayName
    }))
  }
  return obj
}

export async function sendVoiceStateToSocket(socket: Socket) {
  const sUser = socket.data.user as ChannelAccessUser | undefined
  if (!sUser) return
  try {
    const activeChannelIds = Array.from(voiceRooms.keys())
    if (activeChannelIds.length === 0) {
      socket.emit('voice_state', {})
      return
    }
    const snapshot = await loadVoiceStateSnapshot(activeChannelIds)
    socket.emit('voice_state', voiceStateForSocket(sUser, snapshot))
  } catch (e) {
    console.error('Error in sendVoiceStateToSocket:', e)
  }
}

// Один снимок членства на весь broadcast: канал→сервер/владелец/приватность и
// сервер→участники/роли читаются одним запросом, а каждый сокет лишь фильтрует
// готовую карту в памяти. Роли обязательны: membership без admin/moderator не
// открывает приватный voice-канал.
async function loadVoiceStateSnapshot(activeChannelIds: string[]): Promise<VoiceStateSnapshot> {
  const rows = await prisma.$queryRaw<{
    channelId: string
    serverId: string
    type: string
    isPrivate: boolean
    ownerId: string
    userId: string | null
    role: string | null
  }[]>(Prisma.sql`
    SELECT c.id AS "channelId", c."serverId", c.type, c."isPrivate",
           s."ownerId", m."userId", m.role
      FROM "Channel" c
      INNER JOIN "Server" s ON s.id = c."serverId"
      LEFT JOIN "Membership" m ON m."serverId" = c."serverId"
     WHERE c.id IN (${Prisma.join(activeChannelIds)})
  `)
  const channels = new Map<string, VoiceChannelSnapshot>()
  const serverMembers = new Map<string, Map<string, string>>()
  for (const row of rows) {
    channels.set(row.channelId, {
      id: row.channelId,
      serverId: row.serverId,
      type: row.type,
      isPrivate: row.isPrivate,
      ownerId: row.ownerId,
    })
    if (!row.userId || row.role === null) continue
    const members = serverMembers.get(row.serverId) ?? new Map<string, string>()
    members.set(row.userId, row.role)
    serverMembers.set(row.serverId, members)
  }
  return { channels, serverMembers }
}

export function broadcastVoiceState(io: Server) {
  const activeChannelIds = Array.from(voiceRooms.keys())
  if (activeChannelIds.length === 0) {
    for (const s of io.sockets.sockets.values()) s.emit('voice_state', {})
    return
  }
  void loadVoiceStateSnapshot(activeChannelIds)
    .then((snapshot) => {
      for (const s of io.sockets.sockets.values()) {
        const user = s.data.user as ChannelAccessUser | undefined
        if (!user) continue
        s.emit('voice_state', voiceStateForSocket(user, snapshot))
      }
    })
    .catch((e) => console.error('Error in broadcastVoiceState:', e))
}

// Убрать сокет из всех голосовых комнат + уведомить оставшихся (voice_peer_left)
export function removeFromVoice(socketId: string): boolean {
  let changed = false
  for (const [channelId, members] of voiceRooms) {
    const member = members.get(socketId)
    if (member && members.delete(socketId)) {
      revokeMediaPresence(channelId, member.userId, socketId)
      if (!hasMediaPresence(channelId, member.userId)) {
        void removeUserFromMediaRoom(channelId, member.userId, member.username)
      }
      changed = true
      if (members.size === 0) voiceRooms.delete(channelId)
    }
  }
  return changed
}

// Текущие участники пространственной комнаты (для синхронизации позиций новичку/всем).
export function spatialList(room: string): SpatialMember[] {
  const m = spatialRooms.get(room)
  return m ? Array.from(m.values()) : []
}

// Убрать сокет из всех пространственных комнат — вернуть список затронутых комнат (для рассылки).
export function removeFromSpatial(socketId: string): string[] {
  const rooms: string[] = []
  for (const [room, members] of spatialRooms) {
    const member = members.get(socketId)
    if (member && members.delete(socketId)) {
      revokeMediaPresence(room, member.userId, socketId)
      if (!hasMediaPresence(room, member.userId)) {
        void removeUserFromMediaRoom(room, member.userId, member.username)
      }
      rooms.push(room)
      if (members.size === 0) spatialRooms.delete(room)
    }
  }
  return rooms
}

// Убрать ВСЕ другие подключения пользователя (userId) из голосовых и пространственных комнат,
// принудительно отключив их через сокет, чтобы не было конфликтов при переподключении с новой вкладки.
export function ejectUserFromVoiceAndSpatial(io: Server, userId: string, currentSocketId: string): boolean {
  let changed = false
  // 1. Проверяем обычные голосовые комнаты
  for (const [channelId, members] of voiceRooms) {
    for (const [socketId, member] of members) {
      if (member.userId === userId && socketId !== currentSocketId) {
        members.delete(socketId)
        revokeMediaPresence(channelId, member.userId, socketId)
        if (!hasMediaPresence(channelId, member.userId)) {
          void removeUserFromMediaRoom(channelId, member.userId, member.username)
        }
        if (members.size === 0) voiceRooms.delete(channelId)
        io.to(socketId).emit('voice_force_leave', { channelId })
        changed = true
        const otherSocket = io.sockets.sockets.get(socketId)
        if (otherSocket) {
          otherSocket.leave(`channel:${channelId}`)
        }
      }
    }
  }

  // 2. Проверяем пространственные комнаты
  for (const [room, members] of spatialRooms) {
    for (const [socketId, member] of members) {
      if (member.userId === userId && socketId !== currentSocketId) {
        members.delete(socketId)
        revokeMediaPresence(room, member.userId, socketId)
        if (!hasMediaPresence(room, member.userId)) {
          void removeUserFromMediaRoom(room, member.userId, member.username)
        }
        if (members.size === 0) spatialRooms.delete(room)
        io.to(socketId).emit('spatial_force_leave', { room })
        io.to(`spatialroom:${room}`).emit('spatial_left', { userId })
        const otherSocket = io.sockets.sockets.get(socketId)
        if (otherSocket) {
          otherSocket.leave(`spatialroom:${room}`)
        }
      }
    }
  }
  return changed
}

export function ejectUserFromServerVoice(
  io: Server,
  userId: string,
  serverId: string,
  channelIds: string[],
  reason: 'kicked' | 'role_changed' | 'muted' = 'kicked'
) {
  const allowedChannels = new Set(channelIds)
  let voiceChanged = false
  for (const [channelId, members] of voiceRooms) {
    if (!allowedChannels.has(channelId)) continue
    for (const [socketId, member] of members) {
      if (member.userId !== userId) continue
      members.delete(socketId)
      revokeMediaPresence(channelId, member.userId, socketId)
      if (!hasMediaPresence(channelId, member.userId)) {
        void removeUserFromMediaRoom(channelId, member.userId, member.username)
      }
      io.to(socketId).emit('voice_force_leave', { channelId, reason })
      const targetSocket = io.sockets.sockets.get(socketId)
      void targetSocket?.leave(`channel:${channelId}`)
      voiceChanged = true
    }
    if (members.size === 0) voiceRooms.delete(channelId)
  }

  // Полный kick/ban выгоняет и из пространственной комнаты сервера. Понижение
  // роли отзывает только private voice: spatial остаётся доступен участнику.
  if (reason !== 'role_changed') {
    const spatialRoom = `spatial:${serverId}`
    const spatialMembers = spatialRooms.get(spatialRoom)
    if (spatialMembers) {
      for (const [socketId, member] of spatialMembers) {
        if (member.userId !== userId) continue
        spatialMembers.delete(socketId)
        revokeMediaPresence(spatialRoom, member.userId, socketId)
        const targetSocket = io.sockets.sockets.get(socketId)
        if (targetSocket) {
          targetSocket.data.spatialRoom = undefined
          void targetSocket.leave(`spatialroom:${spatialRoom}`)
        }
        io.to(`spatialroom:${spatialRoom}`).emit('spatial_left', { userId })
      }
      if (spatialMembers.size === 0) spatialRooms.delete(spatialRoom)
    }
  }
  if (voiceChanged) broadcastVoiceState(io)
}

export function closeVoiceChannelState(io: Server, channelId: string) {
  const members = voiceRooms.get(channelId)
  if (!members) return
  for (const [socketId, member] of members) {
    revokeMediaPresence(channelId, member.userId, socketId)
    io.to(socketId).emit('voice_force_leave', { channelId, reason: 'channel_deleted' })
  }
  voiceRooms.delete(channelId)
  broadcastVoiceState(io)
}

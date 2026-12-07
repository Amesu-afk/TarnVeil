import { Prisma } from '@prisma/client'
import { isAdmin } from './auth'
import { prisma } from './prisma'

export type ChannelAccessUser = { userId: string; isGlobalAdmin: boolean }
export type EffectiveServerRole = 'owner' | 'admin' | 'moderator' | 'member' | null

export interface ChannelAccessRecord {
  id: string
  serverId: string
  type: string
  isPrivate: boolean
  ownerId: string
  // Заполняются authorizeChannelAccess; необязательны, чтобы прежние вызовы без
  // онбординга (тесты, карточки каналов) продолжали работать.
  onboardingEnabled?: boolean
  rulesAccepted?: boolean
}

export interface ChannelAccessGrant {
  ok: true
  channelId: string
  serverId: string
  type: string
  isPrivate: boolean
  role: EffectiveServerRole
  isGlobalAdmin: boolean
  canAccessPrivate: boolean
}

export type ChannelAccessDecision =
  | ChannelAccessGrant
  | { ok: false; status: 403 | 404; error: string }

interface ChannelAccessRow extends ChannelAccessRecord {
  membershipRole: string | null
}

function effectiveServerRole(
  userId: string,
  ownerId: string,
  membershipRole: string | null
): EffectiveServerRole {
  if (ownerId === userId) return 'owner'
  if (membershipRole === 'admin') return 'admin'
  if (membershipRole === 'moderator') return 'moderator'
  return membershipRole === null ? null : 'member'
}

function canAccessPrivateWithRole(user: ChannelAccessUser, role: EffectiveServerRole): boolean {
  return isAdmin(user) || role === 'owner' || role === 'admin' || role === 'moderator'
}

// Одна и та же effective role используется для входа в канал, выдачи media JWT,
// фильтрации voice_state и join-ответов. Глобальный админ — отдельная ось: ему не
// нужен membership, но role остаётся null, если он не состоит в сообществе.
export function resolveChannelAccess(
  user: ChannelAccessUser,
  channel: ChannelAccessRecord,
  membershipRole: string | null
): ChannelAccessDecision {
  const globalAdmin = isAdmin(user)
  const role = effectiveServerRole(user.userId, channel.ownerId, membershipRole)
  if (!globalAdmin && role === null) {
    return { ok: false, status: 403, error: 'Нет доступа к этому каналу' }
  }

  const canAccessPrivate = canAccessPrivateWithRole(user, role)
  if (channel.isPrivate && !canAccessPrivate) {
    return { ok: false, status: 403, error: 'Нет доступа к этому каналу' }
  }

  // Онбординг: тот же предикат, что canAccessDiscussion. Без него вступивший, но не
  // принявший правила ходил в голос и получал медиа-токены в обход форума.
  const onboardingBypass = globalAdmin || role === 'owner' || role === 'admin' || role === 'moderator'
  if (channel.onboardingEnabled && !channel.rulesAccepted && !onboardingBypass) {
    return { ok: false, status: 403, error: 'Сначала примите правила сообщества' }
  }

  return {
    ok: true,
    channelId: channel.id,
    serverId: channel.serverId,
    type: channel.type,
    isPrivate: channel.isPrivate,
    role,
    isGlobalAdmin: globalAdmin,
    canAccessPrivate,
  }
}

// Канал, владелец и membership пользователя читаются одним запросом. Это важно и
// для voice_join/media session: роль не должна взяться из устаревшего socket.data.
export async function authorizeChannelAccess(
  channelId: string,
  user: ChannelAccessUser
): Promise<ChannelAccessDecision> {
  const rows = await prisma.$queryRaw<ChannelAccessRow[]>(Prisma.sql`
    SELECT c.id, c."serverId", c.type, c."isPrivate", s."ownerId", s."onboardingEnabled",
           m.role AS "membershipRole", m."rulesAccepted"
      FROM "Channel" c
      INNER JOIN "Server" s ON s.id = c."serverId"
      LEFT JOIN "Membership" m
        ON m."serverId" = c."serverId"
       AND m."userId" = ${user.userId}
     WHERE c.id = ${channelId}
     LIMIT 1
  `)
  const channel = rows[0]
  if (!channel) return { ok: false, status: 404, error: 'Канал не найден' }
  return resolveChannelAccess(user, channel, channel.membershipRole)
}

// Для карточек канала в ответах join/list не нужен отдельный запрос на каждый
// channel: достаточно роли участника и владельца, уже полученных вместе с сервером.
export function filterVisibleChannels<T extends { isPrivate: boolean }>(
  channels: T[],
  user: ChannelAccessUser,
  ownerId: string,
  membershipRole: string | null
): T[] {
  const role = effectiveServerRole(user.userId, ownerId, membershipRole)
  const canAccessPrivate = canAccessPrivateWithRole(user, role)
  return canAccessPrivate ? channels : channels.filter((channel) => !channel.isPrivate)
}

import { isAdmin } from './auth'
import { canAccessCallRoom } from './callGrants'
import { authorizeChannelAccess } from './channelAccess'
import { isUserMuted } from './perms'
import { prisma } from './prisma'
import type { ActiveUser } from './requireActiveUser'

export interface MediaProfile {
  displayName: string
  avatarUrl: string | null
}

export type MediaAuthorization =
  | { ok: true; profile: MediaProfile }
  | { ok: false; status: number; error: string }

export async function authorizeMediaRoom(room: string, user: ActiveUser): Promise<MediaAuthorization> {
  // Управляющие символы в имени комнаты — ровно то, что здесь ОТСЕИВАЕТСЯ.
  // eslint-disable-next-line no-control-regex
  if (!room || room.length > 180 || /[\u0000-\u001f\u007f]/.test(room)) {
    return { ok: false, status: 400, error: 'Некорректная комната звонка' }
  }

  // Сообщество, чей мут обязан закрыть и выдачу media-токена: voice-каналы и
  // spatial. Личный звонок (dmcall) к сообществу не привязан — его мут не касается.
  let mutedScopeServerId: string | null = null

  if (room.startsWith('dmcall:')) {
    if (!canAccessCallRoom(room, user.userId, user.sessionId)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому звонку' }
    }
  } else if (room.startsWith('spatial:')) {
    const serverId = room.slice('spatial:'.length)
    if (!serverId) return { ok: false, status: 400, error: 'Некорректная комната' }
    mutedScopeServerId = serverId
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId } },
      })
      if (!member) return { ok: false, status: 403, error: 'Нет доступа к этой комнате' }
    }
  } else {
    const access = await authorizeChannelAccess(room, user)
    if (!access.ok) {
      return { ok: false, status: access.status, error: access.error }
    }
    if (access.type !== 'voice') {
      return { ok: false, status: 400, error: 'Канал не является голосовым' }
    }
    mutedScopeServerId = access.serverId
  }

  // Тот же мут, который запрещает вход в voice/spatial, запрещает и media-токен:
  // иначе «заглушить» обходилась бы прямым запросом /media/session.
  if (mutedScopeServerId && (await isUserMuted(user.userId, mutedScopeServerId)).muted) {
    return { ok: false, status: 403, error: 'Вас заглушили в этом сообществе' }
  }

  const profile = await prisma.user.findUnique({
    where: { id: user.userId },
    select: { displayName: true, avatarUrl: true },
  })
  return {
    ok: true,
    profile: {
      displayName: profile?.displayName ?? user.username,
      avatarUrl: profile?.avatarUrl ?? null,
    },
  }
}

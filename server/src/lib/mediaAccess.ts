import { isAdmin } from './auth'
import { canAccessCallRoom } from './callGrants'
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

  if (room.startsWith('dmcall:')) {
    if (!canAccessCallRoom(room, user.userId, user.sessionId)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому звонку' }
    }
  } else if (room.startsWith('spatial:')) {
    const serverId = room.slice('spatial:'.length)
    if (!serverId) return { ok: false, status: 400, error: 'Некорректная комната' }
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId } },
      })
      if (!member) return { ok: false, status: 403, error: 'Нет доступа к этой комнате' }
    }
  } else {
    const channel = await prisma.channel.findUnique({
      where: { id: room },
      select: { serverId: true, type: true },
    })
    if (!channel) return { ok: false, status: 404, error: 'Канал не найден' }
    if (channel.type !== 'voice') {
      return { ok: false, status: 400, error: 'Канал не является голосовым' }
    }
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } },
      })
      if (!member) return { ok: false, status: 403, error: 'Нет доступа к этому каналу' }
    }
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

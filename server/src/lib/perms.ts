import { prisma } from './prisma'
import { isAdmin } from './auth'

// Проверенный пользователь с глобальной ролью, полученной из БД.
type TokenUser = { userId: string; isGlobalAdmin: boolean }

// Эффективная роль пользователя ВНУТРИ сообщества:
//   'owner'     — владелец (Server.ownerId),
//   'admin'     — администратор сообщества (Membership.role),
//   'moderator' — модератор,
//   'member'    — обычный участник,
//   null        — не участник этого сообщества.
// Глобальный админ сервиса (User.isGlobalAdmin) — отдельная ось и здесь НЕ учитывается:
// его права добавляются через isAdmin() в canManage/canModerate ниже.
export async function serverRole(
  userId: string,
  serverId: string
): Promise<'owner' | 'admin' | 'moderator' | 'member' | null> {
  const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
  if (!server) return null
  if (server.ownerId === userId) return 'owner'
  const m = await prisma.membership.findUnique({
    where: { userId_serverId: { userId, serverId } },
    select: { role: true }
  })
  if (!m) return null
  if (m.role === 'admin') return 'admin'
  if (m.role === 'moderator') return 'moderator'
  return 'member'
}

// Может управлять сообществом «как администратор»: владелец, глобальный админ сервиса
// или участник с ролью 'admin'. ВНИМАНИЕ: удаление самого сообщества и смена владельца
// сюда НЕ входят — это право только владельца (проверяется отдельно в роуте).
export async function canManageServer(user: TokenUser, serverId: string): Promise<boolean> {
  if (isAdmin(user)) return true
  const role = await serverRole(user.userId, serverId)
  return role === 'owner' || role === 'admin'
}

// Может модерировать контент сообщества (форум: закрепить/удалить тему):
// всё вышеперечисленное плюс роль 'moderator'.
export async function canModerateServer(user: TokenUser, serverId: string): Promise<boolean> {
  if (isAdmin(user)) return true
  const role = await serverRole(user.userId, serverId)
  return role === 'owner' || role === 'admin' || role === 'moderator'
}

export function roleRank(role: string | null): number {
  if (role === 'owner') return 0
  if (role === 'admin') return 1
  if (role === 'moderator') return 2
  return 3
}

export function canPunish(actorRole: string | null, targetRole: string | null): boolean {
  return roleRank(actorRole) < roleRank(targetRole)
}

export async function isUserMuted(userId: string, serverId: string): Promise<{ muted: boolean; reason?: string; expiresAt?: Date | null }> {
  const now = new Date()
  const punishment = await prisma.punishment.findFirst({
    where: {
      serverId,
      userId,
      type: 'mute',
      revokedAt: null,
      OR: [
        { expiresAt: null },
        { expiresAt: { gt: now } }
      ]
    },
    orderBy: { createdAt: 'desc' }
  })
  if (!punishment) return { muted: false }
  return { muted: true, reason: punishment.reason, expiresAt: punishment.expiresAt }
}

export async function isUserBanned(userId: string, serverId: string): Promise<{ banned: boolean; reason?: string }> {
  const now = new Date()
  const punishment = await prisma.punishment.findFirst({
    where: {
      serverId,
      userId,
      type: 'ban',
      revokedAt: null,
      OR: [
        { expiresAt: null },
        { expiresAt: { gt: now } }
      ]
    }
  })
  if (!punishment) return { banned: false }
  return { banned: true, reason: punishment.reason }
}

export async function logAudit(serverId: string, adminId: string, adminName: string, action: string, targetType: string, targetId: string, targetName: string | null = null, details: string = '') {
  try { await prisma.adminAction.create({ data: { serverId, adminId, adminName, action, targetType, targetId, targetName, details } }) } catch { /* журнал аудита не критичен: не даём ему сорвать само действие */ }
}

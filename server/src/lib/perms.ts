import { prisma } from './prisma'
import { isAdmin } from './auth'

// Пользователь из подписанного токена (см. lib/auth)
type TokenUser = { userId: string; username: string }

// Эффективная роль пользователя ВНУТРИ сообщества:
//   'owner'     — владелец (Server.ownerId),
//   'admin'     — администратор сообщества (Membership.role),
//   'moderator' — модератор,
//   'member'    — обычный участник,
//   null        — не участник этого сообщества.
// Глобальный админ сервиса (ADMIN_USERS) — отдельная ось и здесь НЕ учитывается:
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

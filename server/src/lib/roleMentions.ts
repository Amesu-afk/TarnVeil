import { prisma } from './prisma'

// Роли, которые реально существуют в Membership.role (владелец — отдельно, по Server.ownerId).
const KNOWN_ROLES = ['admin', 'moderator', 'member'] as const

// Кого уведомлять по упоминаниям ролей <@&роль> в сообщении канала.
// Неизвестные роли игнорируются целиком: если фильтровать «мягко» (пустой фильтр по ролям),
// «<@&что-угодно>» превращается в выборку ВСЕХ участников сервера — пуш-спам на всё
// сообщество, доступный любому его участнику.
export async function resolveRoleMentionTargets(
  serverId: string,
  ownerId: string,
  mentionedRoles: ReadonlySet<string>
): Promise<Set<string>> {
  const targets = new Set<string>()
  const roles = KNOWN_ROLES.filter((r) => mentionedRoles.has(r))
  if (roles.length > 0) {
    const members = await prisma.membership.findMany({
      where: { serverId, role: { in: roles } },
      select: { userId: true }
    })
    for (const m of members) targets.add(m.userId)
  }
  if (mentionedRoles.has('owner')) targets.add(ownerId)
  return targets
}

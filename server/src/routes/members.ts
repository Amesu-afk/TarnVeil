import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { canManageServer, canModerateServer, serverRole, canPunish, roleRank, logAudit } from '../lib/perms'
import { emitToServer, emitToUser, ejectUserFromServer, ejectUserFromServerVoice, joinUserToServer } from '../lib/realtime'
import { deleteMediaRoom, removeUserFromMediaRooms } from '../lib/mediaAdmin'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userCardSelect, userWithLastSeenSelect } from '../lib/userSelect'

async function serverChannelIds(serverId: string): Promise<string[]> {
  const channels = await prisma.channel.findMany({ where: { serverId }, select: { id: true } })
  return channels.map((channel) => channel.id)
}

// Выселить участника из сокет-комнат сервера и его каналов, а заодно из медиа-комнат
// TarnMedia. Нужно одинаково при бане, кике и удалении участника: без второй половины
// выгнанный остаётся висеть в голосовом канале и продолжает слышать сообщество.
async function evictMember(userId: string, username: string | undefined, serverId: string, channelIds: string[]) {
  ejectUserFromServer(userId, serverId, channelIds)
  await removeUserFromMediaRooms(userId, username, serverId, channelIds)
}

// Участники сообщества и модерация: роли, вступление/исключение, наказания, аудит.
export async function memberRoutes(app: FastifyInstance) {
  // Полный состав сообщества. /servers отдаёт только предпросмотр (первые 100)
  // и memberCount — иначе ответ рос вместе с самым большим сервером. Курсор —
  // id membership-а: он уникален, а порядок совпадает с предпросмотром.
  app.get('/servers/:serverId/members', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } },
      select: { id: true }
    })
    if (!membership && !isAdmin(user)) return reply.code(403).send({ error: 'Вы не участник сообщества' })

    const query = request.query as { limit?: string; cursor?: string; search?: string }
    const parsedLimit = Number(query.limit)
    const limit = Number.isFinite(parsedLimit) ? Math.min(200, Math.max(1, Math.floor(parsedLimit))) : 100
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : ''
    const cursor = typeof query.cursor === 'string' && query.cursor.length > 0 ? query.cursor : undefined
    const where = {
      serverId,
      ...(search
        ? {
            user: {
              OR: [
                { username: { contains: search, mode: 'insensitive' as const } },
                { displayName: { contains: search, mode: 'insensitive' as const } }
              ]
            }
          }
        : {})
    }
    const [rows, total, roleCounts] = await Promise.all([
      prisma.membership.findMany({
        where,
        orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
          id: true,
          role: true,
          rulesAccepted: true,
          user: { select: userWithLastSeenSelect }
        }
      }),
      prisma.membership.count({ where }),
      prisma.membership.groupBy({ by: ['role'], where: { serverId }, _count: { _all: true } })
    ])
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const counts = { owner: 1, admin: 0, moderator: 0, member: 0 }
    for (const row of roleCounts) {
      const role = row.role === 'admin' || row.role === 'moderator' ? row.role : 'member'
      counts[role] += row._count._all
    }
    // Владелец хранится не в role, а в Server.ownerId: в roleCounts он посчитан
    // как member, поэтому вычитаем его из member и показываем отдельной строкой.
    if (counts.member > 0) counts.member -= 1
    return reply.send({
      members: page.map((row) => ({
        ...row.user,
        role: row.user.id === server.ownerId ? 'owner' : row.role,
        rulesAccepted: row.rulesAccepted
      })),
      nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
      memberCount: total,
      roleCounts: counts
    })
  })

  // Назначить роль участнику. Иерархия: владелец всё, админ — только мод/участник.
  app.post('/servers/:serverId/members/:userId/role', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const requested = (request.body as { role?: string }).role
    const role = requested === 'admin' ? 'admin' : requested === 'moderator' ? 'moderator' : 'member'

    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (userId === server.ownerId) return reply.code(400).send({ error: 'Роль владельца нельзя изменить' })

    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole || roleRank(actorRole) > 1) return reply.code(403).send({ error: 'Недостаточно прав' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(404).send({ error: 'Участник не найден' })
    if (roleRank(actorRole) >= roleRank(targetRole)) return reply.code(403).send({ error: 'Нельзя менять роль участнику с более высокой или равной ролью' })
    if (role === 'admin' && actorRole !== 'owner') return reply.code(403).send({ error: 'Только владелец может назначать администраторов' })

    await prisma.membership.update({ where: { userId_serverId: { userId, serverId } }, data: { role } })
    const target = await prisma.user.findUnique({ where: { id: userId } })
    // admin/moderator → member отзывает доступ ко ВСЕМ приватным voice-каналам
    // сервера. Глобальный админ сохраняет доступ даже без membership-роли.
    if (role === 'member' && (targetRole === 'admin' || targetRole === 'moderator') && !isAdmin(target)) {
      const privateVoiceChannels = await prisma.channel.findMany({
        where: { serverId, type: 'voice', isPrivate: true },
        select: { id: true },
      })
      ejectUserFromServerVoice(userId, serverId, privateVoiceChannels.map((channel) => channel.id), 'role_changed')
    }
    await logAudit(serverId, user.userId, user.username, 'change_role', 'user', userId, target?.username, `Role changed to ${role}`)
    return reply.send({ role })
  })

  // Прямое добавление участников (без приглашений)
  app.post('/servers/:serverId/members', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    const { memberIds } = (request.body ?? {}) as { memberIds: string[] }
    if (!Array.isArray(memberIds)) return reply.code(400).send({ error: 'Некорректный список участников' })

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      include: { memberships: true }
    })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Только администратор может добавлять участников' })

    const existing = new Set(server.memberships.map(m => m.userId))
    // Потолок за один запрос: иначе один вызов createMany на 10k строк.
    const requested = Array.from(new Set(memberIds))
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && !existing.has(id))
      .slice(0, 100)
    // Несуществующий id раньше доходил до FK и превращался в 500.
    const known = requested.length > 0
      ? new Set((await prisma.user.findMany({ where: { id: { in: requested } }, select: { id: true } })).map(u => u.id))
      : new Set<string>()
    const toAdd = requested.filter(id => known.has(id))

    // Активный бан сообщества должен переживать удаление membership-а: иначе
    // «добавить участника» становился обходом бана (все гейты — форум, голос,
    // файлы — смотрят на membership, а не на Punishment). Отказ, а не тихий
    // пропуск: модератор обязан увидеть, что бан ещё действует, и снять его.
    if (toAdd.length > 0) {
      const now = new Date()
      const banned = await prisma.punishment.findMany({
        where: {
          serverId,
          userId: { in: toAdd },
          type: 'ban',
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        },
        select: { userId: true }
      })
      if (banned.length > 0) {
        return reply.code(409).send({ error: 'Нельзя добавить забаненных участников — сначала снимите бан', code: 'member_banned', userIds: banned.map(b => b.userId) })
      }
    }

    if (toAdd.length > 0) {
      await prisma.membership.createMany({
        data: toAdd.map(id => ({ serverId, userId: id }))
      })
      for (const id of toAdd) joinUserToServer(id, serverId)
    }
    return reply.send({ ok: true })
  })

  // Выход из сервера или удаление участника
  app.delete('/servers/:serverId/members/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string, userId: string }

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      include: { memberships: true }
    })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    const channelIds = await serverChannelIds(serverId)

    // Самостоятельный выход или кик владельцем/админом
    if (user.userId !== userId) {
      const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
      const targetRole = await serverRole(userId, serverId)
      if (!actorRole || !canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Недостаточно прав для удаления участника' })
    }

    const member = server.memberships.find(m => m.userId === userId)
    if (member) {
      if (userId === server.ownerId) {
        // Передача владельца: не «первому в списке», а старшему по роли (admin →
        // moderator → member), при равенстве — кто раньше вступил. Иначе случайный
        // новый участник получал полный контроль над сообществом.
        const rank = (role: string) => (role === 'admin' ? 3 : role === 'moderator' ? 2 : 1)
        const remaining = server.memberships
          .filter(m => m.userId !== userId)
          .sort((a, b) => rank(b.role) - rank(a.role) || a.joinedAt.getTime() - b.joinedAt.getTime())
        if (remaining.length === 0) {
          await prisma.server.delete({ where: { id: serverId } })
        } else {
          await prisma.$transaction([
            prisma.server.update({ where: { id: serverId }, data: { ownerId: remaining[0].userId } }),
            prisma.membership.delete({ where: { userId_serverId: { userId, serverId } } })
          ])
        }
      } else {
        await prisma.membership.delete({ where: { userId_serverId: { userId, serverId } } })
      }
      // При выходе (и при понижении владельца до админа) его инвайты тоже гасятся:
      // без этого ушедший сохраняет канал вступления, который создал ещё участником.
      await prisma.invite.deleteMany({ where: { serverId, createdBy: userId } })
      const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } })
      await evictMember(userId, target?.username, serverId, channelIds)

      // Если последний участник удалил сообщество целиком, закрываем и сами TarnMedia-комнаты.
      if (userId === server.ownerId && server.memberships.length === 1) {
        await Promise.all([...channelIds, `spatial:${serverId}`].map(deleteMediaRoom))
      }
    }
    return reply.send({ ok: true })
  })

  // Замутить участника
  app.post('/servers/:serverId/members/:userId/mute', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const { reason, duration } = (request.body ?? {}) as { reason?: string; duration?: number }
    // duration в минутах. Раньше строка/отрицательное число давали NaN-дату,
    // и мут либо не ставился, либо вёл себя непредсказуемо.
    const minutes = duration === undefined ? 0 : duration
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 365 * 24 * 60)
      return reply.code(400).send({ error: 'Некорректная длительность мута' })
    if (typeof reason === 'string' && reason.length > 500)
      return reply.code(400).send({ error: 'Причина слишком длинная' })
    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole) return reply.code(403).send({ error: 'Вы не участник сообщества' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(400).send({ error: 'Пользователь не участник сообщества' })
    if (!canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Нельзя замутить участника с более высокой или равной ролью' })
    const expiresAt = minutes ? new Date(Date.now() + minutes * 60 * 1000) : null
    await prisma.punishment.create({ data: { serverId, userId, moderatorId: user.userId, type: 'mute', reason: reason || '', expiresAt } })
    const target = await prisma.user.findUnique({ where: { id: userId } })
    // Мут теперь значит «молчит везде», а не «не пишет в форум»: выселяем из всех
    // голосовых каналов сообщества и из пространственной комнаты (voice_join,
    // spatial_join и /media/session отклоняют вход, пока мут активен). Членство и
    // доступ к форуму остаются — в отличие от бана/кика, сервер-комнаты не трогаем.
    const channelIds = await serverChannelIds(serverId)
    ejectUserFromServerVoice(userId, serverId, channelIds, 'muted')
    await removeUserFromMediaRooms(userId, target?.username, serverId, channelIds)
    await logAudit(serverId, user.userId, user.username, 'mute', 'user', userId, target?.username, `Reason: ${reason || 'None'}, Duration: ${minutes || 'Forever'}`)
    emitToServer(serverId, 'member_punished', { serverId, userId, type: 'mute', expiresAt })
    return reply.send({ ok: true })
  })

  // Снять мут
  app.post('/servers/:serverId/members/:userId/unmute', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    if (!(await canModerateServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    const now = new Date()
    await prisma.punishment.updateMany({
      where: { serverId, userId, type: 'mute', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      data: { revokedAt: now }
    })
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'unmute', 'user', userId, target?.username)
    emitToServer(serverId, 'member_unpunished', { serverId, userId, type: 'mute' })
    return reply.send({ ok: true })
  })

  // Забанить участника
  app.post('/servers/:serverId/members/:userId/ban', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const { reason, duration } = (request.body ?? {}) as { reason?: string; duration?: number }
    const minutes = duration === undefined ? 0 : duration
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 365 * 24 * 60)
      return reply.code(400).send({ error: 'Некорректная длительность бана' })
    if (typeof reason === 'string' && reason.length > 500)
      return reply.code(400).send({ error: 'Причина слишком длинная' })
    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole) return reply.code(403).send({ error: 'Вы не участник сообщества' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(400).send({ error: 'Пользователь не участник сообщества' })
    if (!canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Нельзя забанить участника с более высокой или равной ролью' })
    const expiresAt = minutes ? new Date(Date.now() + minutes * 60 * 1000) : null
    await prisma.$transaction([
      prisma.punishment.create({ data: { serverId, userId, moderatorId: user.userId, type: 'ban', reason: reason || '', expiresAt } }),
      prisma.membership.delete({ where: { userId_serverId: { userId, serverId } } }),
      // Инвайты забаненного отзываем той же транзакцией: без этого его старый
      // код продолжал бы приводить людей в сообщество, из которого его выгнали.
      prisma.invite.deleteMany({ where: { serverId, createdBy: userId } })
    ])
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'ban', 'user', userId, target?.username, `Reason: ${reason || 'None'}, Duration: ${minutes || 'Forever'}`)

    await evictMember(userId, target?.username, serverId, await serverChannelIds(serverId))

    emitToServer(serverId, 'member_punished', { serverId, userId, type: 'ban' })
    emitToUser(userId, 'server_kicked', { serverId })
    return reply.send({ ok: true })
  })

  // Разбанить
  app.post('/servers/:serverId/members/:userId/unban', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    const now = new Date()
    await prisma.punishment.updateMany({
      where: { serverId, userId, type: 'ban', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      data: { revokedAt: now }
    })
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'unban', 'user', userId, target?.username)
    return reply.send({ ok: true })
  })

  // Список банов сообщества
  app.get('/servers/:serverId/bans', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canModerateServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    const now = new Date()
    const bans = await prisma.punishment.findMany({
      where: { serverId, type: 'ban', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: { createdAt: 'desc' }
    })
    const userIds = bans.map(b => b.userId)
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: userCardSelect })
    const userMap = new Map(users.map(u => [u.id, u]))
    return reply.send({ bans: bans.map(b => ({ ...b, user: userMap.get(b.userId) || null })) })
  })

  // Кикнуть участника
  app.post('/servers/:serverId/members/:userId/kick', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const { reason } = (request.body ?? {}) as { reason?: string }
    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole) return reply.code(403).send({ error: 'Вы не участник сообщества' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(400).send({ error: 'Пользователь не участник сообщества' })
    if (!canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Нельзя кикнуть участника с более высокой или равной ролью' })
    await prisma.$transaction([
      prisma.punishment.create({ data: { serverId, userId, moderatorId: user.userId, type: 'kick', reason: reason || '' } }),
      prisma.membership.delete({ where: { userId_serverId: { userId, serverId } } }),
      // Та же логика, что и при бане: кикнутый не оставляет после себя живые коды.
      prisma.invite.deleteMany({ where: { serverId, createdBy: userId } })
    ])
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'kick', 'user', userId, target?.username, `Reason: ${reason || 'None'}`)

    await evictMember(userId, target?.username, serverId, await serverChannelIds(serverId))

    emitToUser(userId, 'server_kicked', { serverId })
    return reply.send({ ok: true })
  })

  // Аудит модерации
  app.get('/servers/:serverId/audit', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { serverId } = request.params as { serverId: string }
    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })

    const auditLogs = await prisma.adminAction.findMany({ where: { serverId }, orderBy: { createdAt: 'desc' }, take: 100 })
    return reply.send({ auditLogs })
  })
}

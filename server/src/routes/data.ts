import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { prisma } from '../lib/prisma'
import { getUserFromHeader, isAdmin } from '../lib/auth'
import { canManageServer, canModerateServer, serverRole, canPunish, isUserMuted, isUserBanned, roleRank, logAudit } from '../lib/perms'
import { emitToServer, emitToUser } from '../lib/realtime'

export async function dataRoutes(app: FastifyInstance) {
  // Список серверов, в которых состоит пользователь (вместе с каналами).
  // Админ видит ВСЕ серверы — для модерации.
  app.get('/servers', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    if (isAdmin(user)) {
      const servers = await prisma.server.findMany({
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          avatarUrl: true,
          bannerUrl: true,
          ownerId: true,
          rules: true,
          onboardingEnabled: true,
          categories: {
            orderBy: { position: 'asc' }
          },
          channels: {
            select: { id: true, name: true, type: true, categoryId: true, isPrivate: true },
            orderBy: { createdAt: 'asc' }
          },
          memberships: {
            orderBy: { joinedAt: 'asc' },
            select: { role: true, rulesAccepted: true, user: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } }
          }
        }
      })
      return reply.send({
        servers: servers.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          avatarUrl: s.avatarUrl,
          bannerUrl: s.bannerUrl,
          ownerId: s.ownerId,
          rules: s.rules,
          onboardingEnabled: s.onboardingEnabled,
          categories: s.categories,
          channels: s.channels,
          members: s.memberships.map((m) => ({ ...m.user, role: m.user.id === s.ownerId ? 'owner' : m.role, rulesAccepted: m.rulesAccepted }))
        }))
      })
    }

    const memberships = await prisma.membership.findMany({
      where: { userId: user.userId },
      orderBy: { joinedAt: 'asc' },
      select: {
        server: {
          select: {
            id: true,
            name: true,
            description: true,
            avatarUrl: true,
            bannerUrl: true,
            ownerId: true,
            rules: true,
            onboardingEnabled: true,
            categories: {
              orderBy: { position: 'asc' }
            },
            channels: {
              select: { id: true, name: true, type: true, categoryId: true, isPrivate: true },
              orderBy: { createdAt: 'asc' }
            },
            memberships: {
              orderBy: { joinedAt: 'asc' },
              select: { role: true, rulesAccepted: true, user: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } }
            }
          }
        }
      }
    })

    return reply.send({
      servers: memberships.map((m) => {
        const myRole = m.server.memberships.find(mm => mm.user.id === user.userId)?.role
        const isMod = m.server.ownerId === user.userId || myRole === 'admin' || myRole === 'moderator'
        
        return {
          id: m.server.id,
          name: m.server.name,
          description: m.server.description,
          avatarUrl: m.server.avatarUrl,
          bannerUrl: m.server.bannerUrl,
          ownerId: m.server.ownerId,
          rules: m.server.rules,
          onboardingEnabled: m.server.onboardingEnabled,
          categories: m.server.categories,
          channels: isMod ? m.server.channels : m.server.channels.filter(c => !c.isPrivate),
          members: m.server.memberships.map((mm) => ({
            ...mm.user,
            role: mm.user.id === m.server.ownerId ? 'owner' : mm.role,
            rulesAccepted: mm.rulesAccepted
          }))
        }
      })
    })
  })

  // Назначить роль участнику. Иерархия: владелец всё, админ — только мод/участник.
  app.post('/servers/:serverId/members/:userId/role', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    await logAudit(serverId, user.userId, user.username, 'change_role', 'user', userId, target?.username, `Role changed to ${role}`)
    return reply.send({ role })
  })

  // История сообщений канала (последние 50 или результаты поиска)
  app.get('/channels/:channelId/messages', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { channelId } = request.params as { channelId: string }
    const { search } = request.query as { search?: string }

    // Читать историю канала может только участник его сервера (или админ) —
    // иначе любой авторизованный мог бы вытащить переписку чужого сервера по id канала.
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    let member = null;
    if (!isAdmin(user)) {
      member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member) return reply.code(403).send({ error: 'Нет доступа к этому каналу' })
    }

    const messages = await prisma.message.findMany({
      where: { 
        channelId,
        ...(search ? { content: { contains: search } } : {}),
        ...(member ? { createdAt: { gte: member.joinedAt } } : {})
      },
      orderBy: { createdAt: 'desc' }, // берём 50 САМЫХ НОВЫХ (или 100 при поиске)
      take: search ? 100 : 50,
      select: {
        id: true,
        content: true,
        channelId: true,
        createdAt: true,
        attachmentUrl: true,
        attachmentName: true,
        attachmentType: true,
        attachmentSize: true,
        author: { select: { id: true, username: true, displayName: true, avatarUrl: true } }
      }
    })

    messages.reverse() // отдаём в хронологическом порядке (сначала старые)
    return reply.send({ messages })
  })

  // Создать новый сервер: сразу создаётся канал «общий», а владелец становится участником
  app.post('/servers', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { name } = (request.body ?? {}) as { name?: string }
    const trimmed = (name ?? '').trim()
    if (trimmed.length < 2) return reply.code(400).send({ error: 'Название — минимум 2 символа' })

    const server = await prisma.server.create({
      data: {
        name: trimmed,
        ownerId: user.userId,
        channels: { create: [{ name: 'общий' }] },
        memberships: { create: [{ userId: user.userId }] }
      },
      select: {
        id: true,
        name: true,
        description: true,
        avatarUrl: true,
        bannerUrl: true,
        rules: true,
        onboardingEnabled: true,
        categories: true,
        channels: { select: { id: true, name: true, type: true, categoryId: true, isPrivate: true } }
      }
    })
    return reply.code(201).send({ server })
  })

  // Создать канал в существующем сервере (только участник сервера)
  app.post('/servers/:serverId/channels', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { serverId } = request.params as { serverId: string }
    const { name, type, categoryId, isPrivate } = (request.body ?? {}) as { name?: string; type?: string, categoryId?: string, isPrivate?: boolean }
    const trimmed = (name ?? '').trim().toLowerCase().replace(/\s+/g, '-')
    if (!trimmed) return reply.code(400).send({ error: 'Укажи название канала' })

    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member && !isAdmin(user)) return reply.code(403).send({ error: 'Ты не участник этого сервера' })

    const channel = await prisma.channel.create({
      data: { name: trimmed, type: type === 'voice' ? 'voice' : 'text', serverId, categoryId: categoryId || null, isPrivate: isPrivate || false },
      select: { id: true, name: true, type: true, categoryId: true, isPrivate: true }
    })
    return reply.code(201).send({ channel })
  })

  // Создать приглашение в сервер (только участник) — возвращает короткий код
  app.post('/servers/:serverId/invites', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { serverId } = request.params as { serverId: string }
    const { maxUses, expiresIn } = (request.body ?? {}) as { maxUses?: number, expiresIn?: number }
    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member && !isAdmin(user)) return reply.code(403).send({ error: 'Ты не участник этого сервера' })

    const code = randomBytes(6).toString('base64url').slice(0, 8)
    const expiresAt = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null
    await prisma.invite.create({ data: { code, serverId, createdBy: user.userId, maxUses: maxUses || 0, expiresAt } })
    return reply.code(201).send({ code })
  })

  // Вступить в сервер по коду приглашения (идемпотентно)
  app.post('/invites/:code/join', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { code } = request.params as { code: string }
    const invite = await prisma.invite.findUnique({ where: { code } })
    if (!invite) return reply.code(404).send({ error: 'Приглашение не найдено' })

    if (invite.expiresAt && invite.expiresAt < new Date()) return reply.code(403).send({ error: 'Приглашение истекло' })
    if (invite.maxUses > 0 && invite.uses >= invite.maxUses) return reply.code(403).send({ error: 'Приглашение больше недоступно' })

    const banCheck = await isUserBanned(user.userId, invite.serverId)
    if (banCheck.banned) return reply.code(403).send({ error: 'Вы забанены в этом сообществе' })

    const existingMember = await prisma.membership.findUnique({ where: { userId_serverId: { userId: user.userId, serverId: invite.serverId } } })
    if (!existingMember) {
      await prisma.$transaction([
        prisma.membership.create({ data: { userId: user.userId, serverId: invite.serverId } }),
        prisma.invite.update({ where: { code }, data: { uses: { increment: 1 } } })
      ])
    }

    const server = await prisma.server.findUnique({
      where: { id: invite.serverId },
      select: {
        id: true,
        name: true,
        description: true,
        avatarUrl: true,
        bannerUrl: true,
        rules: true,
        onboardingEnabled: true,
        categories: true,
        channels: { select: { id: true, name: true, type: true, categoryId: true, isPrivate: true }, orderBy: { createdAt: 'asc' } }
      }
    })
    return reply.send({ server })
  })

  // Удалить сервер (только владелец). Каскадом удаляются каналы, сообщения, участники, приглашения.
  app.delete('/servers/:serverId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { serverId } = request.params as { serverId: string }
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (server.ownerId !== user.userId && !isAdmin(user))
      return reply.code(403).send({ error: 'Удалять может только владелец' })

    await prisma.server.delete({ where: { id: serverId } })
    return reply.send({ ok: true })
  })

  // Переименовать сервер (только владелец или админ)
  app.patch('/servers/:serverId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    const { name, description, avatarUrl, bannerUrl, onboardingEnabled, rules } = (request.body ?? {}) as { name?: string; description?: string | null; avatarUrl?: string | null; bannerUrl?: string | null; onboardingEnabled?: boolean; rules?: string | null }
    
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (!(await canManageServer(user, serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
      
    const updateData: any = {}
    if (typeof name === 'string') {
      const trimmed = name.trim()
      if (trimmed.length >= 2) updateData.name = trimmed
    }
    if (description !== undefined) updateData.description = description
    if (avatarUrl !== undefined) updateData.avatarUrl = avatarUrl
    if (bannerUrl !== undefined) updateData.bannerUrl = bannerUrl
    if (typeof onboardingEnabled === 'boolean') updateData.onboardingEnabled = onboardingEnabled
    if (rules !== undefined) updateData.rules = rules

    if (Object.keys(updateData).length > 0) {
      const updated = await prisma.server.update({
        where: { id: serverId },
        data: updateData,
        select: { id: true, name: true, description: true, avatarUrl: true, bannerUrl: true, onboardingEnabled: true, rules: true }
      })
      emitToServer(serverId, 'server_updated', { serverId, ...updated })
      return reply.send({ server: updated })
    }
    return reply.send({ ok: true })
  })

  // Передача прав владельца
  app.post('/servers/:serverId/transfer-owner', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    const { newOwnerId } = (request.body ?? {}) as { newOwnerId: string }
    
    const server = await prisma.server.findUnique({ where: { id: serverId } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (server.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может передать права' })
    if (!newOwnerId || newOwnerId === user.userId) return reply.code(400).send({ error: 'Неверный пользователь' })
      
    const newOwnerMember = await prisma.membership.findUnique({ where: { userId_serverId: { userId: newOwnerId, serverId } } })
    if (!newOwnerMember) return reply.code(400).send({ error: 'Пользователь не состоит в сообществе' })
      
    await prisma.$transaction([
      prisma.server.update({ where: { id: serverId }, data: { ownerId: newOwnerId } }),
      prisma.membership.update({ where: { userId_serverId: { userId: user.userId, serverId } }, data: { role: 'admin' } })
    ])
    
    emitToServer(serverId, 'server_updated', { serverId, ownerId: newOwnerId })
    return reply.send({ ok: true })
  })

  // Прямое добавление участников (без приглашений)
  app.post('/servers/:serverId/members', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    const { memberIds } = (request.body ?? {}) as { memberIds: string[] }
    
    const server = await prisma.server.findUnique({
      where: { id: serverId },
      include: { memberships: true }
    })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Только администратор может добавлять участников' })
    
    const existing = new Set(server.memberships.map(m => m.userId))
    const toAdd = Array.from(new Set(memberIds)).filter(id => typeof id === 'string' && !existing.has(id))
    
    if (toAdd.length > 0) {
      await prisma.membership.createMany({
        data: toAdd.map(id => ({ serverId, userId: id }))
      })
    }
    return reply.send({ ok: true })
  })

  // Выход из сервера или удаление участника
  app.delete('/servers/:serverId/members/:userId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId, userId } = request.params as { serverId: string, userId: string }
    
    const server = await prisma.server.findUnique({
      where: { id: serverId },
      include: { memberships: true }
    })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    
    // Самостоятельный выход или кик владельцем/админом
    if (user.userId !== userId) {
      const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
      const targetRole = await serverRole(userId, serverId)
      if (!actorRole || !canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Недостаточно прав для удаления участника' })
    }
    
    const member = server.memberships.find(m => m.userId === userId)
    if (member) {
      if (userId === server.ownerId) {
        // Передача владельца
        const remaining = server.memberships.filter(m => m.userId !== userId)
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
    }
    return reply.send({ ok: true })
  })

  // Переименовать канал (только владелец сервера)
  app.patch('/channels/:channelId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { channelId } = request.params as { channelId: string }
    const { name } = (request.body ?? {}) as { name?: string }
    const trimmed = (name ?? '').trim().toLowerCase().replace(/\s+/g, '-')
    if (!trimmed) return reply.code(400).send({ error: 'Укажи название канала' })
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    if (!(await canManageServer(user, channel.serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
    const updated = await prisma.channel.update({
      where: { id: channelId },
      data: { name: trimmed },
      select: { id: true, name: true, type: true, categoryId: true, isPrivate: true }
    })
    return reply.send({ channel: updated })
  })

  // Удалить канал (только владелец сервера) — сообщения удалятся каскадом
  app.delete('/channels/:channelId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { channelId } = request.params as { channelId: string }
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    if (!(await canManageServer(user, channel.serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
    await prisma.channel.delete({ where: { id: channelId } })
    return reply.send({ ok: true })
  })

  // Очистить все сообщения канала (только владелец сервера)
  app.delete('/channels/:channelId/messages', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { channelId } = request.params as { channelId: string }
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    if (!(await canManageServer(user, channel.serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
    await prisma.message.deleteMany({ where: { channelId } })
    return reply.send({ ok: true })
  })
  // Замутить участника
  app.post('/servers/:serverId/members/:userId/mute', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const { reason, duration } = (request.body ?? {}) as { reason?: string; duration?: number }
    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole) return reply.code(403).send({ error: 'Вы не участник сообщества' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(400).send({ error: 'Пользователь не участник сообщества' })
    if (!canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Нельзя замутить участника с более высокой или равной ролью' })
    const expiresAt = duration ? new Date(Date.now() + duration * 60 * 1000) : null
    await prisma.punishment.create({ data: { serverId, userId, moderatorId: user.userId, type: 'mute', reason: reason || '', expiresAt } })
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'mute', 'user', userId, target?.username, `Reason: ${reason || 'None'}, Duration: ${duration || 'Forever'}`)
    emitToServer(serverId, 'member_punished', { serverId, userId, type: 'mute', expiresAt })
    return reply.send({ ok: true })
  })

  // Снять мут
  app.post('/servers/:serverId/members/:userId/unmute', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const { reason, duration } = (request.body ?? {}) as { reason?: string; duration?: number }
    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole) return reply.code(403).send({ error: 'Вы не участник сообщества' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(400).send({ error: 'Пользователь не участник сообщества' })
    if (!canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Нельзя забанить участника с более высокой или равной ролью' })
    const expiresAt = duration ? new Date(Date.now() + duration * 60 * 1000) : null
    await prisma.$transaction([
      prisma.punishment.create({ data: { serverId, userId, moderatorId: user.userId, type: 'ban', reason: reason || '', expiresAt } }),
      prisma.membership.delete({ where: { userId_serverId: { userId, serverId } } })
    ])
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'ban', 'user', userId, target?.username, `Reason: ${reason || 'None'}, Duration: ${duration || 'Forever'}`)
    emitToServer(serverId, 'member_punished', { serverId, userId, type: 'ban' })
    emitToUser(userId, 'server_kicked', { serverId })
    return reply.send({ ok: true })
  })

  // Разбанить
  app.post('/servers/:serverId/members/:userId/unban', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    if (!(await canModerateServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    const now = new Date()
    const bans = await prisma.punishment.findMany({
      where: { serverId, type: 'ban', revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      orderBy: { createdAt: 'desc' }
    })
    const userIds = bans.map(b => b.userId)
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true, displayName: true, avatarUrl: true } })
    const userMap = new Map(users.map(u => [u.id, u]))
    return reply.send({ bans: bans.map(b => ({ ...b, user: userMap.get(b.userId) || null })) })
  })

  // Кикнуть участника
  app.post('/servers/:serverId/members/:userId/kick', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const { reason } = (request.body ?? {}) as { reason?: string }
    const actorRole = isAdmin(user) ? 'owner' : await serverRole(user.userId, serverId)
    if (!actorRole) return reply.code(403).send({ error: 'Вы не участник сообщества' })
    const targetRole = await serverRole(userId, serverId)
    if (!targetRole) return reply.code(400).send({ error: 'Пользователь не участник сообщества' })
    if (!canPunish(actorRole, targetRole)) return reply.code(403).send({ error: 'Нельзя кикнуть участника с более высокой или равной ролью' })
    await prisma.$transaction([
      prisma.punishment.create({ data: { serverId, userId, moderatorId: user.userId, type: 'kick', reason: reason || '' } }),
      prisma.membership.delete({ where: { userId_serverId: { userId, serverId } } })
    ])
    const target = await prisma.user.findUnique({ where: { id: userId } })
    await logAudit(serverId, user.userId, user.username, 'kick', 'user', userId, target?.username, `Reason: ${reason || 'None'}`)
    emitToUser(userId, 'server_kicked', { serverId })
    return reply.send({ ok: true })
  })

  // Аудит модерации
  app.get('/servers/:serverId/audit', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { serverId } = request.params as { serverId: string }
    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })

    const auditLogs = await prisma.adminAction.findMany({ where: { serverId }, orderBy: { createdAt: 'desc' }, take: 100 })
    return reply.send({ auditLogs })
  })

  // Принять правила сервера
  app.post('/servers/:serverId/accept-rules', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    
    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member) return reply.code(404).send({ error: 'Вы не участник сервера' })
    
    await prisma.membership.update({
      where: { userId_serverId: { userId: user.userId, serverId } },
      data: { rulesAccepted: true }
    })
    return reply.send({ ok: true })
  })

  // Создать категорию
  app.post('/servers/:serverId/categories', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    const { name, position } = (request.body ?? {}) as { name?: string; position?: number }
    const trimmed = (name ?? '').trim()
    if (!trimmed) return reply.code(400).send({ error: 'Укажи название категории' })

    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    const category = await prisma.category.create({
      data: { name: trimmed, position: position ?? 0, serverId }
    })
    return reply.code(201).send({ category })
  })

  // Удалить категорию
  app.delete('/categories/:categoryId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { categoryId } = request.params as { categoryId: string }
    
    const category = await prisma.category.findUnique({ where: { id: categoryId } })
    if (!category) return reply.code(404).send({ error: 'Категория не найдена' })
    
    if (!(await canManageServer(user, category.serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    await prisma.category.delete({ where: { id: categoryId } })
    return reply.send({ ok: true })
  })
}

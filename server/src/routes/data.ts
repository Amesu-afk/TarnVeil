import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { prisma } from '../lib/prisma'
import { getUserFromHeader, isAdmin } from '../lib/auth'
import { canManageServer } from '../lib/perms'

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
          ownerId: true,
          channels: {
            select: { id: true, name: true, type: true },
            orderBy: { createdAt: 'asc' }
          },
          memberships: {
            orderBy: { joinedAt: 'asc' },
            select: { role: true, user: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } }
          }
        }
      })
      return reply.send({
        servers: servers.map((s) => ({
          id: s.id,
          name: s.name,
          ownerId: s.ownerId,
          channels: s.channels,
          members: s.memberships.map((m) => ({ ...m.user, role: m.user.id === s.ownerId ? 'owner' : m.role }))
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
            ownerId: true,
            channels: {
              select: { id: true, name: true, type: true },
              orderBy: { createdAt: 'asc' }
            },
            memberships: {
              orderBy: { joinedAt: 'asc' },
              select: { role: true, user: { select: { id: true, username: true, displayName: true, avatarUrl: true, lastSeenAt: true } } }
            }
          }
        }
      }
    })

    return reply.send({
      servers: memberships.map((m) => ({
        id: m.server.id,
        name: m.server.name,
        ownerId: m.server.ownerId,
        channels: m.server.channels,
        members: m.server.memberships.map((mm) => ({
          ...mm.user,
          role: mm.user.id === m.server.ownerId ? 'owner' : mm.role
        }))
      }))
    })
  })

  // Назначить роль участнику (admin | moderator | member). Может владелец сообщества,
  // его администратор или глобальный админ сервиса. Роль владельца менять нельзя.
  app.post('/servers/:serverId/members/:userId/role', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId, userId } = request.params as { serverId: string; userId: string }
    const requested = (request.body as { role?: string }).role
    const role = requested === 'admin' ? 'admin' : requested === 'moderator' ? 'moderator' : 'member'

    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    if (userId === server.ownerId) return reply.code(400).send({ error: 'Роль владельца нельзя изменить' })

    try {
      await prisma.membership.update({ where: { userId_serverId: { userId, serverId } }, data: { role } })
    } catch {
      return reply.code(404).send({ error: 'Участник не найден' })
    }
    return reply.send({ role })
  })

  // История сообщений канала (последние 50)
  app.get('/channels/:channelId/messages', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { channelId } = request.params as { channelId: string }

    // Читать историю канала может только участник его сервера (или админ) —
    // иначе любой авторизованный мог бы вытащить переписку чужого сервера по id канала.
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    if (!isAdmin(user)) {
      const member = await prisma.membership.findUnique({
        where: { userId_serverId: { userId: user.userId, serverId: channel.serverId } }
      })
      if (!member) return reply.code(403).send({ error: 'Нет доступа к этому каналу' })
    }

    const messages = await prisma.message.findMany({
      where: { channelId },
      orderBy: { createdAt: 'desc' }, // берём 50 САМЫХ НОВЫХ
      take: 50,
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
        channels: { select: { id: true, name: true, type: true } }
      }
    })
    return reply.code(201).send({ server })
  })

  // Создать канал в существующем сервере (только участник сервера)
  app.post('/servers/:serverId/channels', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { serverId } = request.params as { serverId: string }
    const { name, type } = (request.body ?? {}) as { name?: string; type?: string }
    const trimmed = (name ?? '').trim().toLowerCase().replace(/\s+/g, '-')
    if (!trimmed) return reply.code(400).send({ error: 'Укажи название канала' })

    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member && !isAdmin(user)) return reply.code(403).send({ error: 'Ты не участник этого сервера' })

    const channel = await prisma.channel.create({
      data: { name: trimmed, type: type === 'voice' ? 'voice' : 'text', serverId },
      select: { id: true, name: true, type: true }
    })
    return reply.code(201).send({ channel })
  })

  // Создать приглашение в сервер (только участник) — возвращает короткий код
  app.post('/servers/:serverId/invites', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { serverId } = request.params as { serverId: string }
    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member && !isAdmin(user)) return reply.code(403).send({ error: 'Ты не участник этого сервера' })

    const code = randomBytes(6).toString('base64url').slice(0, 8)
    await prisma.invite.create({ data: { code, serverId, createdBy: user.userId } })
    return reply.code(201).send({ code })
  })

  // Вступить в сервер по коду приглашения (идемпотентно)
  app.post('/invites/:code/join', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const { code } = request.params as { code: string }
    const invite = await prisma.invite.findUnique({ where: { code } })
    if (!invite) return reply.code(404).send({ error: 'Приглашение не найдено' })

    await prisma.membership.upsert({
      where: { userId_serverId: { userId: user.userId, serverId: invite.serverId } },
      update: {},
      create: { userId: user.userId, serverId: invite.serverId }
    })

    const server = await prisma.server.findUnique({
      where: { id: invite.serverId },
      select: {
        id: true,
        name: true,
        channels: { select: { id: true, name: true, type: true }, orderBy: { createdAt: 'asc' } }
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

  // Переименовать сервер (только владелец)
  app.patch('/servers/:serverId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { serverId } = request.params as { serverId: string }
    const { name } = (request.body ?? {}) as { name?: string }
    const trimmed = (name ?? '').trim()
    if (trimmed.length < 2) return reply.code(400).send({ error: 'Название — минимум 2 символа' })
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (!(await canManageServer(user, serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
    const updated = await prisma.server.update({
      where: { id: serverId },
      data: { name: trimmed },
      select: { id: true, name: true }
    })
    return reply.send({ server: updated })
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
      select: { id: true, name: true, type: true }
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
}

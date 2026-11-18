import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { canManageServer } from '../lib/perms'
import { closeVoiceChannel, emitToServer } from '../lib/realtime'
import { deleteMediaRoom } from '../lib/mediaAdmin'
import { requireActiveUser } from '../lib/requireActiveUser'
import { channelCardSelect } from '../lib/serverSelect'

// Структура сообщества: каналы и категории. Любое изменение здесь рассылает
// server_structure_changed — клиенты перечитывают сайдбар сообщества.
export async function channelRoutes(app: FastifyInstance) {
  // Создать канал в существующем сервере (только участник сервера).
  // Лимит на частоту: создание канала рассылает server_structure_changed всем
  // участникам, поэтому потоковая генерация каналов — это спам структуры.
  app.post('/servers/:serverId/channels', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { serverId } = request.params as { serverId: string }
    const { name, type, categoryId, isPrivate } = (request.body ?? {}) as { name?: string; type?: string, categoryId?: string, isPrivate?: boolean }
    const channelType = type === 'voice' ? 'voice' : 'text'
    const rawName = (name ?? '').trim()
    const normalizedName = channelType === 'voice'
      ? rawName.slice(0, 80)
      : rawName.toLowerCase().replace(/\s+/g, '-').slice(0, 80)
    if (!normalizedName) return reply.code(400).send({ error: 'Укажи название канала' })

    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member && !isAdmin(user)) return reply.code(403).send({ error: 'Ты не участник этого сервера' })

    // Категория обязана принадлежать этому же серверу: иначе канал можно
    // прицепить к чужой структуре, и её id утечёт в ответе.
    if (categoryId) {
      const category = await prisma.category.findFirst({
        where: { id: categoryId, serverId },
        select: { id: true }
      })
      if (!category) return reply.code(400).send({ error: 'Категория не найдена в этом сообществе' })
    }

    const channel = await prisma.channel.create({
      data: { name: normalizedName, type: channelType, serverId, categoryId: categoryId || null, isPrivate: isPrivate || false },
      select: channelCardSelect
    })
    emitToServer(serverId, 'server_structure_changed', { serverId })
    return reply.code(201).send({ channel })
  })

  // Переименовать канал (только владелец сервера)
  app.patch('/channels/:channelId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { channelId } = request.params as { channelId: string }
    const { name } = (request.body ?? {}) as { name?: string }
    const rawName = (name ?? '').trim()
    if (!rawName) return reply.code(400).send({ error: 'Укажи название канала' })
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true, type: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    if (!(await canManageServer(user, channel.serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
    const normalizedName = channel.type === 'voice'
      ? rawName.slice(0, 80)
      : rawName.toLowerCase().replace(/\s+/g, '-').slice(0, 80)
    const updated = await prisma.channel.update({
      where: { id: channelId },
      data: { name: normalizedName },
      select: channelCardSelect
    })
    emitToServer(channel.serverId, 'server_structure_changed', { serverId: channel.serverId })
    return reply.send({ channel: updated })
  })

  // Удалить канал (только владелец сервера) — сообщения удалятся каскадом
  app.delete('/channels/:channelId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { channelId } = request.params as { channelId: string }
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true, type: true }
    })
    if (!channel) return reply.code(404).send({ error: 'Канал не найден' })
    if (!(await canManageServer(user, channel.serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })
    await prisma.channel.delete({ where: { id: channelId } })
    if (channel.type === 'voice') {
      closeVoiceChannel(channelId)
      await deleteMediaRoom(channelId)
    }
    emitToServer(channel.serverId, 'server_structure_changed', { serverId: channel.serverId })
    return reply.send({ ok: true })
  })

  // Создать категорию
  app.post('/servers/:serverId/categories', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    const { name, position } = (request.body ?? {}) as { name?: string; position?: number }
    const trimmed = (name ?? '').trim()
    if (!trimmed) return reply.code(400).send({ error: 'Укажи название категории' })

    if (!(await canManageServer(user, serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    const safePosition = typeof position === 'number' && Number.isFinite(position)
      ? Math.max(-10_000, Math.min(10_000, Math.trunc(position)))
      : 0
    const category = await prisma.category.create({
      data: { name: trimmed.slice(0, 80), position: safePosition, serverId }
    })
    return reply.code(201).send({ category })
  })

  // Удалить категорию
  app.delete('/categories/:categoryId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { categoryId } = request.params as { categoryId: string }

    const category = await prisma.category.findUnique({ where: { id: categoryId } })
    if (!category) return reply.code(404).send({ error: 'Категория не найдена' })

    if (!(await canManageServer(user, category.serverId))) return reply.code(403).send({ error: 'Недостаточно прав' })
    await prisma.category.delete({ where: { id: categoryId } })
    return reply.send({ ok: true })
  })
}

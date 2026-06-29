import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader } from '../lib/auth'
import { decryptDM } from '../lib/dmCrypto'
import { emitToUser } from '../lib/realtime'

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const

async function isGroupMember(groupId: string, userId: string) {
  return prisma.groupDmMember.findUnique({
    where: { groupId_userId: { groupId, userId } },
    select: { id: true, lastReadAt: true, joinedAt: true }
  })
}

export async function groupDmRoutes(app: FastifyInstance) {
  app.get('/group-dms', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const memberships = await prisma.groupDmMember.findMany({
      where: { userId: user.userId },
      include: {
        group: {
          include: {
            members: { orderBy: { joinedAt: 'asc' }, include: { user: { select: userSelect } } },
            messages: {
              take: 1,
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              include: { sender: { select: userSelect } }
            }
          }
        }
      }
    })

    const groups = await Promise.all(
      memberships.map(async (membership) => {
        const group = membership.group
        const last = group.messages[0] ?? null
        const unreadCount = await prisma.groupDmMessage.count({
          where: {
            groupId: group.id,
            senderId: { not: user.userId },
            createdAt: { gt: membership.lastReadAt }
          }
        })
        return {
          id: group.id,
          name: group.name,
          avatarUrl: group.avatarUrl,
          ownerId: group.ownerId,
          createdAt: group.createdAt,
          updatedAt: group.updatedAt,
          members: group.members.map((member) => member.user),
          unreadCount,
          lastMessage: last
            ? {
                ...last,
                content: decryptDM(last.content)
              }
            : null
        }
      })
    )
    groups.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
    return reply.send({ groups })
  })

  app.post('/group-dms', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { name, memberIds } = (request.body ?? {}) as { name?: string; memberIds?: string[] }
    const cleanName = (name ?? '').trim().slice(0, 50)
    const selected = Array.from(new Set((memberIds ?? []).filter((id) => typeof id === 'string' && id !== user.userId)))
    if (cleanName.length < 2) return reply.code(400).send({ error: 'Название должно содержать минимум 2 символа' })
    if (selected.length < 2 || selected.length > 9)
      return reply.code(400).send({ error: 'Выберите от 2 до 9 друзей' })

    const friendships = await prisma.friendship.count({
      where: {
        status: 'accepted',
        OR: selected.flatMap((friendId) => [
          { requesterId: user.userId, addresseeId: friendId },
          { requesterId: friendId, addresseeId: user.userId }
        ])
      }
    })
    if (friendships !== selected.length) return reply.code(403).send({ error: 'В группу можно добавить только друзей' })

    const group = await prisma.groupDm.create({
      data: {
        name: cleanName,
        ownerId: user.userId,
        members: {
          create: [user.userId, ...selected].map((userId) => ({ userId }))
        }
      },
      include: { members: { orderBy: { joinedAt: 'asc' }, include: { user: { select: userSelect } } } }
    })
    for (const memberId of [user.userId, ...selected]) emitToUser(memberId, 'group_dm_update', { groupId: group.id })
    return reply.code(201).send({
      group: {
        id: group.id,
        name: group.name,
        avatarUrl: group.avatarUrl,
        ownerId: group.ownerId,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
        members: group.members.map((member) => member.user),
        unreadCount: 0,
        lastMessage: null
      }
    })
  })

  app.get('/group-dms/:groupId/messages', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId } = request.params as { groupId: string }
    const { before, limit: rawLimit } = request.query as { before?: string; limit?: string }
    const member = await isGroupMember(groupId, user.userId)
    if (!member) return reply.code(403).send({ error: 'Нет доступа к группе' })

    const parsedLimit = Number(rawLimit)
    const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(10, Math.floor(parsedLimit))) : 50
    if (before) {
      const cursor = await prisma.groupDmMessage.findUnique({ where: { id: before }, select: { groupId: true } })
      if (!cursor || cursor.groupId !== groupId) return reply.code(400).send({ error: 'Некорректный курсор истории' })
    }

    const rows = await prisma.groupDmMessage.findMany({
      where: { 
        groupId,
        createdAt: { gte: member.joinedAt }
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      include: { sender: { select: userSelect } }
    })
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    const nextCursor = hasMore && page.length ? page[page.length - 1].id : null
    page.reverse()
    return reply.send({
      messages: page.map((message) => ({ ...message, content: decryptDM(message.content) })),
      hasMore,
      nextCursor
    })
  })

  app.post('/group-dms/:groupId/read', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId } = request.params as { groupId: string }
    const member = await isGroupMember(groupId, user.userId)
    if (!member) return reply.code(403).send({ error: 'Нет доступа к группе' })
    await prisma.groupDmMember.update({ where: { id: member.id }, data: { lastReadAt: new Date() } })
    return reply.send({ ok: true })
  })

  app.post('/group-dms/:groupId/leave', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId } = request.params as { groupId: string }
    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: { orderBy: { joinedAt: 'asc' } } }
    })
    if (!group || !group.members.some((member) => member.userId === user.userId))
      return reply.code(404).send({ error: 'Группа не найдена' })

    const remaining = group.members.filter((member) => member.userId !== user.userId)
    if (remaining.length === 0) {
      await prisma.groupDm.delete({ where: { id: groupId } })
    } else {
      await prisma.$transaction([
        ...(group.ownerId === user.userId
          ? [prisma.groupDm.update({ where: { id: groupId }, data: { ownerId: remaining[0].userId } })]
          : []),
        prisma.groupDmMember.delete({ where: { groupId_userId: { groupId, userId: user.userId } } })
      ])
    }
    for (const member of group.members) emitToUser(member.userId, 'group_dm_update', { groupId })
    return reply.send({ ok: true })
  })

  app.patch('/group-dms/:groupId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId } = request.params as { groupId: string }
    const { name, avatarUrl } = (request.body ?? {}) as { name?: string; avatarUrl?: string | null }

    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: true }
    })
    if (!group) return reply.code(404).send({ error: 'Группа не найдена' })
    if (group.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может изменять группу' })

    const updateData: any = {}
    if (typeof name === 'string') {
      const cleanName = name.trim().slice(0, 50)
      if (cleanName.length >= 2) updateData.name = cleanName
    }
    if (avatarUrl !== undefined) updateData.avatarUrl = avatarUrl

    if (Object.keys(updateData).length > 0) {
      await prisma.groupDm.update({ where: { id: groupId }, data: updateData })
      for (const member of group.members) emitToUser(member.userId, 'group_dm_update', { groupId })
    }
    return reply.send({ ok: true })
  })

  app.post('/group-dms/:groupId/members', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId } = request.params as { groupId: string }
    const { memberIds } = (request.body ?? {}) as { memberIds: string[] }
    
    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: true }
    })
    if (!group) return reply.code(404).send({ error: 'Группа не найдена' })
    if (group.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может добавлять участников' })
    
    const existing = new Set(group.members.map(m => m.userId))
    const toAdd = Array.from(new Set(memberIds)).filter(id => typeof id === 'string' && !existing.has(id))
    if (group.members.length + toAdd.length > 10) return reply.code(400).send({ error: 'Максимум 10 участников в группе' })
    
    if (toAdd.length > 0) {
      await prisma.groupDmMember.createMany({
        data: toAdd.map(id => ({ groupId, userId: id }))
      })
      
      const newMembers = await prisma.groupDmMember.findMany({ where: { groupId }})
      for (const member of newMembers) emitToUser(member.userId, 'group_dm_update', { groupId })
    }
    return reply.send({ ok: true })
  })

  app.delete('/group-dms/:groupId/members/:userId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId, userId } = request.params as { groupId: string, userId: string }
    
    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: true }
    })
    if (!group) return reply.code(404).send({ error: 'Группа не найдена' })
    if (group.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может удалять участников' })
    if (userId === group.ownerId) return reply.code(400).send({ error: 'Владельца удалить нельзя' })
    
    const member = group.members.find(m => m.userId === userId)
    if (member) {
      await prisma.groupDmMember.delete({ where: { groupId_userId: { groupId, userId } } })
      for (const m of group.members) emitToUser(m.userId, 'group_dm_update', { groupId })
    }
    return reply.send({ ok: true })
  })

  app.delete('/group-dms/:groupId', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const { groupId } = request.params as { groupId: string }
    
    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: true }
    })
    if (!group) return reply.code(404).send({ error: 'Группа не найдена' })
    if (group.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может удалить группу' })
    
    await prisma.groupDm.delete({ where: { id: groupId } })
    for (const m of group.members) emitToUser(m.userId, 'group_dm_update', { groupId })
    return reply.send({ ok: true })
  })
}

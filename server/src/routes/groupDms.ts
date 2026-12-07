import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { emitToUser } from '../lib/realtime'
import { requireActiveUser } from '../lib/requireActiveUser'
import { acceptUploadUrl } from '../lib/attachment'
import { groupDmMessageInclude, groupDmMessageOutput, isGroupDmMessageVisible, type GroupDmMessageViewer } from '../lib/groupDmMessage'
import { userCardSelect } from '../lib/userSelect'
import { anyBlockBetween, blockedIdsFor } from '../lib/blocks'
import { invalidateGroupDmMembers } from '../lib/groupDmMembers'

class GroupMembershipError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function isGroupMember(groupId: string, userId: string) {
  return prisma.groupDmMember.findUnique({
    where: { groupId_userId: { groupId, userId } },
    select: { id: true, lastReadAt: true, joinedAt: true }
  })
}

export async function groupDmRoutes(app: FastifyInstance) {
  app.get('/group-dms', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    // Сообщения заблокированных не видны нигде, включая превью в списке диалогов
    // и счётчик непрочитанного: иначе блок оставлял бы след — «1 новое» от того,
    // кого не видно, и открытая группа, в которой ничего не изменилось.
    const blockedIds = await blockedIdsFor(user.userId)
    const blockedSet = new Set(blockedIds)
    const visibleSender = blockedIds.length > 0 ? { senderId: { notIn: blockedIds } } : {}

    const memberships = await prisma.groupDmMember.findMany({
      where: { userId: user.userId },
      include: {
        group: {
          include: {
            members: { orderBy: { joinedAt: 'asc' }, include: { user: { select: userCardSelect } } },
            messages: {
              take: 1,
              where: visibleSender,
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              include: groupDmMessageInclude
            }
          }
        }
      }
    })

    // Один агрегирующий запрос вместо COUNT на каждую группу: раньше открытие
    // сайдбара делало N+1 запросов (по одному на каждый групповой чат).
    const blockedFilter = blockedIds.length > 0
      ? Prisma.sql`AND m."senderId" NOT IN (${Prisma.join(blockedIds)})`
      : Prisma.empty
    const unreadRows = await prisma.$queryRaw<{ groupId: string; count: bigint }[]>`
      SELECT m."groupId" AS "groupId", count(*) AS count
      FROM "GroupDmMessage" m
      JOIN "GroupDmMember" me ON me."groupId" = m."groupId" AND me."userId" = ${user.userId}
      WHERE m."createdAt" > me."lastReadAt"
        AND m."createdAt" >= me."joinedAt"
        AND m."deletedAt" IS NULL
        AND m."senderId" <> ${user.userId}
        ${blockedFilter}
      GROUP BY m."groupId"
    `
    const unreadByGroup = new Map(unreadRows.map((row) => [row.groupId, Number(row.count)]))

    const groups = memberships.map((membership) => {
      const group = membership.group
      const last = group.messages[0] ?? null
      const viewer: GroupDmMessageViewer = {
        userId: user.userId,
        membership: { groupId: group.id, joinedAt: membership.joinedAt },
        blockedIds: blockedSet
      }
      return {
        id: group.id,
        name: group.name,
        avatarUrl: group.avatarUrl,
        ownerId: group.ownerId,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
        members: group.members.map((member) => member.user),
        unreadCount: unreadByGroup.get(group.id) ?? 0,
        lastMessage: last && isGroupDmMessageVisible(last, viewer) ? groupDmMessageOutput(last, viewer) : null
      }
    })
    groups.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
    return reply.send({ groups })
  })

  app.post('/group-dms', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { name, memberIds } = (request.body ?? {}) as { name?: string; memberIds?: string[] }
    const cleanName = (name ?? '').trim().slice(0, 50)
    // Не массив (объект/число) раньше падал TypeError в filter/new Set → 500.
    const requestedMembers = Array.isArray(memberIds) ? memberIds : []
    const selected = Array.from(new Set(requestedMembers.filter((id) => typeof id === 'string' && id !== user.userId)))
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
    // Дружба с создателем не значит, что выбранные переносят друг друга.
    if (await anyBlockBetween([user.userId, ...selected], [user.userId, ...selected]))
      return reply.code(403).send({ error: 'Нельзя собрать группу из тех, кто заблокировал друг друга' })

    const group = await prisma.groupDm.create({
      data: {
        name: cleanName,
        ownerId: user.userId,
        members: {
          create: [user.userId, ...selected].map((userId) => ({ userId }))
        }
      },
      include: { members: { orderBy: { joinedAt: 'asc' }, include: { user: { select: userCardSelect } } } }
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
    const user = await requireActiveUser(request, reply)
    if (!user) return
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

    // Фильтруем в запросе, а не после выборки: страница обязана содержать `limit`
    // ВИДИМЫХ сообщений, иначе прокрутка вверх упиралась бы в полупустые страницы,
    // а `hasMore` врал бы там, где вся страница целиком от заблокированного.
    const blockedIds = await blockedIdsFor(user.userId)
    const viewer: GroupDmMessageViewer = {
      userId: user.userId,
      membership: { groupId, joinedAt: member.joinedAt },
      blockedIds: new Set(blockedIds)
    }

    const rows = await prisma.groupDmMessage.findMany({
      where: {
        groupId,
        createdAt: { gte: member.joinedAt },
        ...(blockedIds.length > 0 ? { senderId: { notIn: blockedIds } } : {})
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      include: groupDmMessageInclude
    })
    const hasMore = rows.length > limit
    const page = rows.slice(0, limit)
    const nextCursor = hasMore && page.length ? page[page.length - 1].id : null
    page.reverse()
    return reply.send({
      messages: page
        .filter((message) => isGroupDmMessageVisible(message, viewer))
        .map((message) => groupDmMessageOutput(message, viewer)),
      hasMore,
      nextCursor
    })
  })

  app.post('/group-dms/:groupId/read', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { groupId } = request.params as { groupId: string }
    const member = await isGroupMember(groupId, user.userId)
    if (!member) return reply.code(403).send({ error: 'Нет доступа к группе' })
    await prisma.groupDmMember.update({ where: { id: member.id }, data: { lastReadAt: new Date() } })
    return reply.send({ ok: true })
  })

  app.post('/group-dms/:groupId/leave', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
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
    invalidateGroupDmMembers(groupId)
    for (const member of group.members) emitToUser(member.userId, 'group_dm_update', { groupId })
    return reply.send({ ok: true })
  })

  app.patch('/group-dms/:groupId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { groupId } = request.params as { groupId: string }
    const { name, avatarUrl } = (request.body ?? {}) as { name?: string; avatarUrl?: string | null }

    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: true }
    })
    if (!group) return reply.code(404).send({ error: 'Группа не найдена' })
    if (group.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может изменять группу' })

    // Тип от Prisma, а не any — см. тот же приём в communities.ts.
    const updateData: Prisma.GroupDmUpdateInput = {}
    if (typeof name === 'string') {
      const cleanName = name.trim().slice(0, 50)
      if (cleanName.length >= 2) updateData.name = cleanName
    }
    // Аватарка группы: null — убрать; неизменённая — оставить; новая — только со своей
    // подписью загрузки (?u=), чужой файл по известному url поставить нельзя.
    if (avatarUrl !== undefined) {
      const next = avatarUrl ? acceptUploadUrl(avatarUrl, user.userId, group.avatarUrl) : null
      if (avatarUrl && !next) return reply.code(400).send({ error: 'Недопустимый адрес картинки' })
      updateData.avatarUrl = next
    }

    if (Object.keys(updateData).length > 0) {
      await prisma.groupDm.update({ where: { id: groupId }, data: updateData })
      for (const member of group.members) emitToUser(member.userId, 'group_dm_update', { groupId })
    }
    return reply.send({ ok: true })
  })

  app.post('/group-dms/:groupId/members', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { groupId } = request.params as { groupId: string }
    const { memberIds } = (request.body ?? {}) as { memberIds: string[] }
    
    let result
    try {
      result = await prisma.$transaction(async (tx) => {
        // Сериализуем добавления в одну группу и заново читаем состав под блокировкой.
        await tx.$queryRaw`SELECT "id" FROM "GroupDm" WHERE "id" = ${groupId} FOR UPDATE`
        const group = await tx.groupDm.findUnique({ where: { id: groupId }, include: { members: true } })
        if (!group) throw new GroupMembershipError(404, 'Группа не найдена')
        if (group.ownerId !== user.userId) throw new GroupMembershipError(403, 'Только владелец может добавлять участников')
        const existing = new Set(group.members.map(m => m.userId))
        const toAdd = Array.from(new Set(Array.isArray(memberIds) ? memberIds : [])).filter(id => typeof id === 'string' && !existing.has(id))
        if (group.members.length + toAdd.length > 10) throw new GroupMembershipError(400, 'Максимум 10 участников в группе')

        if (toAdd.length > 0) {
          const friendships = await tx.friendship.count({
            where: {
              status: 'accepted',
              OR: toAdd.flatMap((friendId) => [
                { requesterId: user.userId, addresseeId: friendId },
                { requesterId: friendId, addresseeId: user.userId }
              ])
            }
          })
          if (friendships !== toAdd.length) throw new GroupMembershipError(403, 'В группу можно добавить только друзей')
          const members = group.members.map((m) => m.userId)
          if (await anyBlockBetween([...members, ...toAdd], [...members, ...toAdd]))
            throw new GroupMembershipError(403, 'В группе есть участник, с которым он в блокировке')
          await tx.groupDmMember.createMany({ data: toAdd.map(id => ({ groupId, userId: id })) })
        }
        const updatedGroup = await tx.groupDm.update({
          where: { id: groupId },
          data: toAdd.length > 0 ? { updatedAt: new Date() } : {},
          include: {
            members: { orderBy: { joinedAt: 'asc' }, include: { user: { select: userCardSelect } } }
          }
        })
        return { updatedGroup, changed: toAdd.length > 0 }
      })
    } catch (error) {
      if (error instanceof GroupMembershipError) return reply.code(error.status).send({ error: error.message })
      throw error
    }
    const { updatedGroup, changed } = result
    if (changed) invalidateGroupDmMembers(groupId)
    const realtimeGroup = {
      id: updatedGroup.id,
      name: updatedGroup.name,
      avatarUrl: updatedGroup.avatarUrl,
      ownerId: updatedGroup.ownerId,
      createdAt: updatedGroup.createdAt,
      updatedAt: updatedGroup.updatedAt,
      members: updatedGroup.members.map((member) => member.user)
    }
    if (changed) {
      for (const member of updatedGroup.members) {
        emitToUser(member.userId, 'group_dm_update', { groupId, group: realtimeGroup })
      }
    }
    return reply.send({ ok: true, group: realtimeGroup })
  })

  app.delete('/group-dms/:groupId/members/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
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
      invalidateGroupDmMembers(groupId)
      for (const m of group.members) emitToUser(m.userId, 'group_dm_update', { groupId })
    }
    return reply.send({ ok: true })
  })

  app.delete('/group-dms/:groupId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { groupId } = request.params as { groupId: string }
    
    const group = await prisma.groupDm.findUnique({
      where: { id: groupId },
      include: { members: true }
    })
    if (!group) return reply.code(404).send({ error: 'Группа не найдена' })
    if (group.ownerId !== user.userId) return reply.code(403).send({ error: 'Только владелец может удалить группу' })
    
    await prisma.groupDm.delete({ where: { id: groupId } })
    invalidateGroupDmMembers(groupId)
    for (const m of group.members) emitToUser(m.userId, 'group_dm_update', { groupId })
    return reply.send({ ok: true })
  })
}

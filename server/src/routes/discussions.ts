import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { canModerateServer } from '../lib/perms'
import { isUserMuted } from '../lib/perms'
import { emitToServer, emitToUser } from '../lib/realtime'
import { sendPushToUser } from '../lib/push'
import { summarizeReactions } from '../lib/reactions'
import { sanitizeAttachment } from '../lib/attachment'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userCardSelect } from '../lib/userSelect'

// Поля вложения поста — общий select, чтобы не дублировать
const POST_ATTACH = { attachmentUrl: true, attachmentName: true, attachmentType: true, attachmentSize: true }


// Доступ к форуму сервера: членство в сервере или роль администратора + проверка онбординга.
// На уровне модуля (не внутри discussionsRoutes) — переиспользуется из search.ts для той же
// проверки прав при поиске по постам/обсуждениям. Замкнута только на свои параметры + prisma
// из этого файла, поведение существующих вызовов внутри discussionsRoutes не меняется.
export async function canAccessDiscussion(userId: string, serverId: string, admin: boolean): Promise<boolean> {
  if (admin) return true
  const server = await prisma.server.findUnique({ where: { id: serverId }, select: { onboardingEnabled: true, ownerId: true } })
  const m = await prisma.membership.findUnique({ where: { userId_serverId: { userId, serverId } } })
  if (!m) return false
  if (server?.ownerId === userId || m.role === 'admin' || m.role === 'moderator') return true
  if (server?.onboardingEnabled && !m.rulesAccepted) return false
  return true
}

export async function discussionsRoutes(app: FastifyInstance) {
  const canAccess = canAccessDiscussion

  // Список обсуждений сообщества (закреплённые сверху, дальше по активности)
  app.get('/servers/:serverId/discussions', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canAccess(user.userId, serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    const rows = await prisma.discussion.findMany({
      where: { serverId },
      orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }],
      select: {
        id: true,
        title: true,
        tags: true,
        pinned: true,
        createdAt: true,
        updatedAt: true,
        author: { select: userCardSelect },
        _count: { select: { posts: true } },
        posts: { orderBy: { createdAt: 'asc' }, take: 1, select: { content: true } }
      }
    })
    return reply.send({
      discussions: rows.map((d) => ({
        id: d.id,
        title: d.title,
        tags: d.tags ? d.tags.split(',').filter(Boolean) : [],
        pinned: d.pinned,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        author: d.author,
        posts: d._count.posts,
        preview: d.posts[0]?.content || ''
      }))
    })
  })

  // Создать обсуждение (тема + первый пост, если задан текст)
  app.post('/servers/:serverId/discussions', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canAccess(user.userId, serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    const muteCheck = await isUserMuted(user.userId, serverId)
    if (muteCheck.muted) return reply.code(403).send({ error: 'Вы замучены в этом сообществе' })

    const body = request.body as { title?: string; content?: string; tags?: string[] | string }
    const title = (body.title || '').trim().slice(0, 120)
    if (!title) return reply.code(400).send({ error: 'Нужен заголовок' })
    const content = (body.content || '').trim()
    const tags = (Array.isArray(body.tags) ? body.tags.join(',') : body.tags || '').slice(0, 200)

    const d = await prisma.discussion.create({
      data: {
        serverId,
        title,
        tags,
        authorId: user.userId,
        posts: content ? { create: [{ authorId: user.userId, content }] } : undefined
      },
      select: { id: true }
    })
    // Уведомляем участников сервера о новой теме — для индикатора на колокольчике
    emitToServer(serverId, 'discussion_activity', {
      serverId,
      discussionId: d.id,
      title,
      authorId: user.userId
    })
    return reply.send({ id: d.id })
  })

  // Детали обсуждения со всеми постами и реакциями
  app.get('/discussions/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }

    const d = await prisma.discussion.findUnique({
      where: { id },
      select: {
        id: true,
        serverId: true,
        title: true,
        tags: true,
        pinned: true,
        createdAt: true,
        updatedAt: true,
        author: { select: userCardSelect },
        posts: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            parentId: true,
            content: true,
            createdAt: true,
            ...POST_ATTACH,
            author: { select: userCardSelect },
            reactions: { select: { emoji: true, userId: true } }
          }
        }
      }
    })
    if (!d) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canAccess(user.userId, d.serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    return reply.send({
      discussion: {
        id: d.id,
        serverId: d.serverId,
        title: d.title,
        tags: d.tags ? d.tags.split(',').filter(Boolean) : [],
        pinned: d.pinned,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        author: d.author,
        posts: d.posts.map((p) => ({
          id: p.id,
          parentId: p.parentId,
          content: p.content,
          createdAt: p.createdAt,
          attachmentUrl: p.attachmentUrl,
          attachmentName: p.attachmentName,
          attachmentType: p.attachmentType,
          attachmentSize: p.attachmentSize,
          author: p.author,
          reactions: summarizeReactions(p.reactions, user.userId)
        }))
      }
    })
  })

  // Добавить пост (ответ). parentId — ответ на конкретный пост
  app.post('/discussions/:id/posts', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const body = request.body as { content?: string; parentId?: string; attachment?: unknown }
    const content = (body.content || '').trim()
    const attachment = sanitizeAttachment(body.attachment, user.userId)
    if (!content && !attachment) return reply.code(400).send({ error: 'Пустой пост' })

    const disc = await prisma.discussion.findUnique({ where: { id }, select: { serverId: true, title: true } })
    if (!disc) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canAccess(user.userId, disc.serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    const muteCheck = await isUserMuted(user.userId, disc.serverId)
    if (muteCheck.muted) return reply.code(403).send({ error: 'Вы замучены в этом сообществе' })

    const post = await prisma.post.create({
      data: {
        discussionId: id,
        parentId: body.parentId || null,
        authorId: user.userId,
        content,
        attachmentUrl: attachment?.url ?? null,
        attachmentName: attachment?.name ?? null,
        attachmentType: attachment?.type ?? null,
        attachmentSize: attachment?.size ?? null
      },
      select: { id: true, parentId: true, content: true, createdAt: true, ...POST_ATTACH, author: { select: userCardSelect } }
    })
    // «подпрыгивает» в списке по активности
    await prisma.discussion.update({ where: { id }, data: { updatedAt: new Date() } })
    // Уведомляем участников сервера о новом сообщении — для индикатора на колокольчике
    emitToServer(disc.serverId, 'discussion_activity', {
      serverId: disc.serverId,
      discussionId: id,
      title: disc.title,
      authorId: user.userId
    })

    // Упоминания: парсим <@userId> и шлём персональное уведомление каждому
    const mentionRe = /<@([a-zA-Z0-9_-]+)>/g
    const mentionedIds = new Set<string>()
    let mentionMatch: RegExpExecArray | null
    while ((mentionMatch = mentionRe.exec(content)) !== null) mentionedIds.add(mentionMatch[1])
    if (mentionedIds.size > 0) {
      const validMembers = await prisma.membership.findMany({
        where: { serverId: disc.serverId, userId: { in: [...mentionedIds] } },
        select: { userId: true }
      })
      const authorName = (post as { author: { displayName?: string | null; username: string } }).author.displayName
        || (post as { author: { username: string } }).author.username
      for (const mem of validMembers) {
        if (mem.userId === user.userId) continue
        emitToUser(mem.userId, 'mention', {
          discussionId: id,
          serverId: disc.serverId,
          authorName,
          content: content.slice(0, 100)
        })
        // Сокет-событие видит только открытое приложение; упоминание должно догонять
        // и на свёрнутом устройстве — как это уже работает в личке и звонках.
        sendPushToUser(
          mem.userId,
          {
            title: `${authorName} упомянул вас`,
            body: content.slice(0, 100) || '📎 Вложение',
            data: { type: 'discussion_mention', serverId: disc.serverId, discussionId: id }
          },
          'mention'
        ).catch(() => {})
      }
    }

    return reply.send({ post: { ...post, reactions: [] } })
  })

  // Реакция на пост (тогл: есть → убрать, нет → поставить)
  app.post('/posts/:id/reactions', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const emoji = ((request.body as { emoji?: string }).emoji || '').trim().slice(0, 16)
    if (!emoji) return reply.code(400).send({ error: 'Нет эмодзи' })

    const post = await prisma.post.findUnique({
      where: { id },
      select: { discussion: { select: { serverId: true } } }
    })
    if (!post) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canAccess(user.userId, post.discussion.serverId, isAdmin(user))))
      return reply.code(403).send({ error: 'Нет доступа' })

    const existing = await prisma.reaction.findUnique({
      where: { postId_userId_emoji: { postId: id, userId: user.userId, emoji } }
    })
    if (existing) {
      await prisma.reaction.delete({ where: { id: existing.id } })
      return reply.send({ reacted: false })
    }
    await prisma.reaction.create({ data: { postId: id, userId: user.userId, emoji } })
    return reply.send({ reacted: true })
  })

  // Закрепить/открепить обсуждение (владелец сервера или админ)
  app.post('/discussions/:id/pin', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const d = await prisma.discussion.findUnique({
      where: { id },
      select: { pinned: true, serverId: true }
    })
    if (!d) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canModerateServer(user, d.serverId))) return reply.code(403).send({ error: 'Нет прав' })
    await prisma.discussion.update({ where: { id }, data: { pinned: !d.pinned } })
    return reply.send({ pinned: !d.pinned })
  })

  // Удалить обсуждение (автор темы, владелец сервера или админ)
  app.delete('/discussions/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const d = await prisma.discussion.findUnique({
      where: { id },
      select: { authorId: true, serverId: true }
    })
    if (!d) return reply.code(404).send({ error: 'Не найдено' })
    const canDelete = d.authorId === user.userId || (await canModerateServer(user, d.serverId))
    if (!canDelete) return reply.code(403).send({ error: 'Нет прав' })
    await prisma.discussion.delete({ where: { id } }) // каскадом удалит посты и реакции
    return reply.send({ ok: true })
  })

  // Удалить отдельный пост/ответ (автор поста, модератор/владелец сервера или глобальный админ).
  // Реакции и дочерние ответы уходят каскадом (onDelete: Cascade в схеме на parent и reactions).
  app.delete('/posts/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const post = await prisma.post.findUnique({
      where: { id },
      select: { authorId: true, discussion: { select: { serverId: true } } }
    })
    if (!post) return reply.code(404).send({ error: 'Не найдено' })
    const canDelete = post.authorId === user.userId || (await canModerateServer(user, post.discussion.serverId))
    if (!canDelete) return reply.code(403).send({ error: 'Нет прав' })
    await prisma.post.delete({ where: { id } })
    return reply.send({ ok: true })
  })
}

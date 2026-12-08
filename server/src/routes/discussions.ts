import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { bearerAccountRateKey, isAdmin } from '../lib/auth'
import { canModerateServer } from '../lib/perms'
import { isUserMuted } from '../lib/perms'
import { emitToServer, emitToUser } from '../lib/realtime'
import { sendPushToUser } from '../lib/push'
import { REACTION_EMOJIS, summarizeReactions } from '../lib/reactions'
import { sanitizeAttachment } from '../lib/attachment'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userCardSelect } from '../lib/userSelect'
import { blockedIdsFor } from '../lib/blocks'
import { discussionPage, InvalidDiscussionPageQuery } from '../lib/discussionPage'
import { embedForClient } from '../lib/embed'

// Поля вложения поста — общий select, чтобы не дублировать
const POST_ATTACH = { attachmentUrl: true, attachmentName: true, attachmentType: true, attachmentSize: true }

// Потолок текста поста: как сообщение в личке, но с запасом для длинных разборов.
// Заодно ограничивает работу парсера упоминаний и размер пушей.
const MAX_POST_LENGTH = 20_000
// Один пост не должен рассылать неограниченное число персональных пушей.
const MAX_MENTIONS_PER_POST = 50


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
      // Без потолка список рос бесконечно вместе с числом тем сообщества.
      take: 100,
      select: {
        id: true,
        title: true,
        tags: true,
        pinned: true,
        createdAt: true,
        updatedAt: true,
        author: { select: userCardSelect },
        _count: { select: { posts: true } },
        posts: { orderBy: { createdAt: 'asc' }, take: 1, select: { content: true, authorId: true } }
      }
    })
    // Превью — это первый пост, то есть тело темы. От заблокированного оно не
    // показывается: тема в списке остаётся (её видят все), но читать его текст,
    // пусть и в одну строку, — ровно то, от чего человек закрылся.
    const blockedIds = new Set(await blockedIdsFor(user.userId))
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
        preview: d.posts[0] && !blockedIds.has(d.posts[0].authorId)
          ? (d.posts[0].content.length > 1000 ? `${d.posts[0].content.slice(0, 1000)}…` : d.posts[0].content)
          : ''
      }))
    })
  })

  // Лента обсуждений по всем моим сообществам одним запросом (для Главной):
  // раньше клиент делал по запросу на каждое сообщество. Права — тот же
  // предикат, что canAccessDiscussion (членство + онбординг), но membership'и
  // читаются одним запросом вместо двух на сообщество.
  app.get('/discussions/recent', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const rawLimit = Number((request.query as { limit?: string }).limit)
    const limit = Number.isInteger(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 20

    const admin = isAdmin(user)
    const memberships = await prisma.membership.findMany({
      where: { userId: user.userId },
      select: {
        serverId: true,
        role: true,
        rulesAccepted: true,
        server: { select: { ownerId: true, onboardingEnabled: true } }
      }
    })
    const serverIds = memberships
      .filter((m) => admin
        || m.server.ownerId === user.userId
        || m.role === 'admin'
        || m.role === 'moderator'
        || !(m.server.onboardingEnabled && !m.rulesAccepted))
      .map((m) => m.serverId)
    if (serverIds.length === 0) return reply.send({ discussions: [], counts: {} })

    const [rows, grouped] = await Promise.all([
      prisma.discussion.findMany({
        where: { serverId: { in: serverIds } },
        orderBy: { updatedAt: 'desc' },
        take: limit,
        select: {
          id: true,
          title: true,
          tags: true,
          pinned: true,
          createdAt: true,
          updatedAt: true,
          serverId: true,
          author: { select: userCardSelect },
          server: { select: { name: true, avatarUrl: true } },
          _count: { select: { posts: true } },
          posts: { orderBy: { createdAt: 'asc' }, take: 1, select: { content: true, authorId: true } }
        }
      }),
      // Точные счётчики тем по сообществам (раньше клиент считал длину списка,
      // обрезанного на сервере сотней).
      prisma.discussion.groupBy({
        by: ['serverId'],
        where: { serverId: { in: serverIds } },
        _count: { _all: true }
      })
    ])
    const blockedIds = new Set(await blockedIdsFor(user.userId))
    return reply.send({
      discussions: rows.map((d) => ({
        id: d.id,
        serverId: d.serverId,
        serverName: d.server.name,
        serverAvatarUrl: d.server.avatarUrl,
        title: d.title,
        tags: d.tags ? d.tags.split(',').filter(Boolean) : [],
        pinned: d.pinned,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        author: d.author,
        posts: d._count.posts,
        preview: d.posts[0] && !blockedIds.has(d.posts[0].authorId)
          ? (d.posts[0].content.length > 1000 ? `${d.posts[0].content.slice(0, 1000)}…` : d.posts[0].content)
          : ''
      })),
      counts: Object.fromEntries(grouped.map((g) => [g.serverId, g._count._all]))
    })
  })

  // Создать обсуждение (тема + первый пост, если задан текст)
  app.post('/servers/:serverId/discussions', { config: { rateLimit: { max: 10, timeWindow: '10 minutes', keyGenerator: bearerAccountRateKey } } }, async (request, reply) => {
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
    // Тот же потолок, что у обычных постов: раньше первый пост темы проверкой не проходил,
    // и одним запросом в тело уезжал почти мегабайт текста в каждое превью списка.
    if (content.length > MAX_POST_LENGTH) return reply.code(400).send({ error: 'Пост слишком длинный' })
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

    const pageQuery = request.query as { limit?: string; after?: string; before?: string; start?: string; latest?: string }
    if (Object.keys(pageQuery).length) {
      const d = await prisma.discussion.findUnique({ where: { id }, select: {
        id: true, serverId: true, title: true, tags: true, pinned: true, createdAt: true, updatedAt: true, author: { select: userCardSelect },
      } })
      if (!d) return reply.code(404).send({ error: 'Не найдено' })
      if (!(await canAccess(user.userId, d.serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })
      try {
        const page = await discussionPage(id, user.userId, pageQuery)
        return reply.send({ discussion: { ...d, tags: d.tags.split(',').filter(Boolean), ...page } })
      } catch (error) {
        if (error instanceof InvalidDiscussionPageQuery) return reply.code(400).send({ error: error.message })
        throw error
      }
    }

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
          // Legacy-клиенты без параметров пагинации раньше получали ВСЕ посты
          // темы (на 100k это гигантский ответ и O(посты × реакции)). Отдаём
          // последние 500 в хронологическом порядке; новые клиенты ходят через
          // discussionPage и лимит не затрагивают.
          orderBy: { createdAt: 'desc' },
          take: 500,
          select: {
            id: true,
            parentId: true,
            content: true,
            createdAt: true,
            editedAt: true,
            embed: true,
            ...POST_ATTACH,
            author: { select: userCardSelect },
            reactions: { select: { emoji: true, userId: true } }
          }
        }
      }
    })
    if (!d) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canAccess(user.userId, d.serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    // Посты заблокированных не отдаём вовсе. Ответы ОСТАЛЬНЫХ на скрытый пост
    // при этом не пропадают: они перецепляются к ближайшему видимому предку —
    // иначе выкинутая ветка утащила бы за собой чужие сообщения, а простое
    // удаление узла оставило бы сирот с parentId в пустоту.
    const blocked = new Set(await blockedIdsFor(user.userId))
    // Запрос взял последние 500 в обратном порядке — возвращаем хронологию.
    const posts = d.posts.slice().reverse()
    const parentOf = new Map(posts.map((p) => [p.id, p.parentId]))
    const hiddenIds = new Set(posts.filter((p) => blocked.has(p.author.id)).map((p) => p.id))
    const visibleParent = (parentId: string | null): string | null => {
      let current = parentId
      const seen = new Set<string>()
      while (current && hiddenIds.has(current)) {
        if (seen.has(current)) return null // защита от цикла в данных
        seen.add(current)
        current = parentOf.get(current) ?? null
      }
      return current ?? null
    }
    const visiblePosts = posts.filter((p) => !hiddenIds.has(p.id))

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
        posts: visiblePosts.map((p) => ({
          id: p.id,
          parentId: visibleParent(p.parentId),
          content: p.content,
          createdAt: p.createdAt,
          editedAt: p.editedAt,
          attachmentUrl: p.attachmentUrl,
          attachmentName: p.attachmentName,
          attachmentType: p.attachmentType,
          attachmentSize: p.attachmentSize,
          embed: embedForClient(p.embed),
          author: p.author,
          // Реакции заблокированных тоже не считаются: иначе от них оставался бы след
          // в виде счётчика, под которым не видно кто.
          reactions: summarizeReactions(
            blocked.size > 0 ? p.reactions.filter((r) => !blocked.has(r.userId)) : p.reactions,
            user.userId
          )
        }))
      }
    })
  })

  // Добавить пост (ответ). parentId — ответ на конкретный пост
  app.post('/discussions/:id/posts', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const body = request.body as { content?: string; parentId?: string; attachment?: unknown }
    const content = (body.content || '').trim()
    const attachment = sanitizeAttachment(body.attachment, user.userId)
    if (!content && !attachment) return reply.code(400).send({ error: 'Пустой пост' })
    // Пост — такая же пользовательская запись, как сообщение в личке, но раньше
    // ограничивался только bodyLimit Fastify (1 МиБ). Держим разумный потолок.
    if (content.length > MAX_POST_LENGTH) return reply.code(400).send({ error: 'Пост слишком длинный' })

    const disc = await prisma.discussion.findUnique({
      where: { id },
      select: {
        serverId: true,
        title: true,
        server: { select: { onboardingEnabled: true, ownerId: true } }
      }
    })
    if (!disc) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canAccess(user.userId, disc.serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    const muteCheck = await isUserMuted(user.userId, disc.serverId)
    if (muteCheck.muted) return reply.code(403).send({ error: 'Вы замучены в этом сообществе' })

    if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
      if (typeof body.parentId !== 'string') return reply.code(400).send({ error: 'Некорректный ответ' })
      const parent = await prisma.post.findFirst({ where: { id: body.parentId, discussionId: id }, select: { authorId: true } })
      if (!parent) return reply.code(400).send({ error: 'Сообщение для ответа не найдено' })
      if ((await blockedIdsFor(user.userId)).includes(parent.authorId)) return reply.code(403).send({ error: 'Нет доступа' })
    }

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
      select: { id: true, parentId: true, content: true, createdAt: true, editedAt: true, ...POST_ATTACH, author: { select: userCardSelect } }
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

    // Упоминания: парсим <@userId> и шлём персональное уведомление каждому.
    // Список ограничен: иначе один пост с сотней упоминаний превращается в
    // усилитель пушей и запросов к базе.
    const mentionRe = /<@([a-zA-Z0-9_-]+)>/g
    const mentionedIds = new Set<string>()
    let mentionMatch: RegExpExecArray | null
    while ((mentionMatch = mentionRe.exec(content)) !== null) {
      if (mentionedIds.size >= MAX_MENTIONS_PER_POST) break
      mentionedIds.add(mentionMatch[1])
    }
    if (mentionedIds.size > 0) {
      const validMembers = await prisma.membership.findMany({
        where: { serverId: disc.serverId, userId: { in: [...mentionedIds] } },
        select: {
          userId: true,
          role: true,
          rulesAccepted: true,
          user: { select: { isGlobalAdmin: true } }
        }
      })
      // Упоминание — единственная дорожка, по которой заблокированный мог бы дотянуться
      // до заблокировавшего лично: и всплывашкой, и пушем с куском своего текста.
      const blockedFromAuthor = new Set(await blockedIdsFor(user.userId))
      const authorName = (post as { author: { displayName?: string | null; username: string } }).author.displayName
        || (post as { author: { username: string } }).author.username
      for (const mem of validMembers) {
        if (mem.userId === user.userId) continue
        if (blockedFromAuthor.has(mem.userId)) continue
        // Упоминание содержит текст поста, поэтому применяем тот же onboarding gate,
        // что и canAccessDiscussion, но без N+1: данные уже пришли в membership snapshot.
        const privileged = mem.user.isGlobalAdmin || disc.server.ownerId === mem.userId ||
          mem.role === 'admin' || mem.role === 'moderator'
        if (disc.server.onboardingEnabled && !mem.rulesAccepted && !privileged) continue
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
    // Тот же белый список, что в личке и группах: иначе сервер принимал любую строку.
    if (!REACTION_EMOJIS.has(emoji)) return reply.code(400).send({ error: 'Недоступная реакция' })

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
      // deleteMany, а не delete: параллельный тоггл уже мог снять её — для клиента
      // это тот же результат, а 500 на гонке не нужен.
      await prisma.reaction.deleteMany({ where: { id: existing.id } })
      return reply.send({ reacted: false })
    }
    try {
      await prisma.reaction.create({ data: { postId: id, userId: user.userId, emoji } })
    } catch (error) {
      // Гонка двух тогглов: вторая вставка упирается в уникальный индекс. Реакция
      // уже стоит — отвечаем как на успех, а не ошибкой.
      if ((error as { code?: string }).code !== 'P2002') throw error
    }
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
    // Переключение по прочитанному значению: два устройства не «залипают» — вторая
    // запись с тем же исходным pinned не найдёт строку и вернёт актуальное состояние.
    const toggled = await prisma.discussion.updateMany({
      where: { id, pinned: d.pinned },
      data: { pinned: !d.pinned }
    })
    if (toggled.count === 0) {
      const current = await prisma.discussion.findUnique({ where: { id }, select: { pinned: true } })
      return reply.send({ pinned: current?.pinned ?? !d.pinned })
    }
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
    // Вебхуки привязаны к обсуждению каскадом: удаление молча стирало бы строки
    // интеграций, а посты в них начинали бы отвечать 404. Сначала отзовите их явно.
    const webhooks = await prisma.webhook.count({ where: { discussionId: id, revokedAt: null } })
    if (webhooks > 0) {
      return reply.code(409).send({
        error: `К обсуждению привязано вебхуков: ${webhooks}. Сначала отзовите их или перенесите в другое обсуждение.`
      })
    }
    await prisma.discussion.delete({ where: { id } }) // каскадом удалит посты и реакции
    return reply.send({ ok: true })
  })

  // Удалить отдельный пост/ответ (автор поста, модератор/владелец сервера или глобальный админ).
  // Реакции и дочерние ответы уходят каскадом (onDelete: Cascade в схеме на parent и reactions).
  // Правка своего поста. Модератор может пост УДАЛИТЬ, но не переписать: чужие слова
  // за подписью автора менять нельзя никому, поэтому здесь только сам автор.
  app.patch('/posts/:id', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const content = ((request.body as { content?: string })?.content || '').trim()
    if (content.length > MAX_POST_LENGTH) return reply.code(400).send({ error: 'Пост слишком длинный' })

    const post = await prisma.post.findUnique({
      where: { id },
      select: {
        authorId: true,
        attachmentUrl: true,
        discussion: { select: { serverId: true } }
      }
    })
    if (!post) return reply.code(404).send({ error: 'Не найдено' })
    if (post.authorId !== user.userId) return reply.code(403).send({ error: 'Можно изменять только свои сообщения' })
    // Пост без текста имеет право на жизнь, только если держится на вложении, —
    // ровно как при создании.
    if (!content && !post.attachmentUrl) return reply.code(400).send({ error: 'Пустой пост' })
    if (!(await canAccess(user.userId, post.discussion.serverId, isAdmin(user)))) {
      return reply.code(403).send({ error: 'Нет доступа' })
    }
    // Мут запрещает писать в сообщество — правка это тоже письмо.
    const muteCheck = await isUserMuted(user.userId, post.discussion.serverId)
    if (muteCheck.muted) return reply.code(403).send({ error: 'Вы замучены в этом сообществе' })

    const updated = await prisma.post.update({
      where: { id },
      data: { content, editedAt: new Date() },
      select: {
        id: true,
        parentId: true,
        content: true,
        createdAt: true,
        editedAt: true,
        ...POST_ATTACH,
        author: { select: userCardSelect },
        reactions: { select: { emoji: true, userId: true } }
      }
    })
    // Правка — не новая активность: тему в списке она не поднимает и колокольчик не трогает.
    return reply.send({
      post: { ...updated, reactions: summarizeReactions(updated.reactions, user.userId) }
    })
  })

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

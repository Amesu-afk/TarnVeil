import type { FastifyInstance } from 'fastify'
import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { prisma } from '../lib/prisma'
import { hashPassword, normalizeUsername } from '../lib/auth'
import { canManageServer, isUserBanned, isUserMuted, logAudit } from '../lib/perms'
import { requireActiveUser } from '../lib/requireActiveUser'
import { emitToServer, ejectUserFromServer } from '../lib/realtime'
import { validateEmbed } from '../lib/embed'
import { acceptUploadUrl } from '../lib/attachment'
import { banActive } from '../lib/ban'

// Вебхуки сообществ — Этап 1 Bot API (docs/bot-api-plan-draft.md).
//
// Владелец/админ создаёт вебхук, указывая обсуждение форума. Внешний сервис
// постит туда без авторизации, парой id+token в URL (как у Discord). Посты пишет
// «бот» — обычный User с isBot: он получает членство, мут и модерацию наравне
// со всеми, а токен нужен только для отправки.
//
// В базе — SHA-256 токена; сам токен показывается один раз при создании.
// Лимит постов считается на вебхук (keyGenerator), а не на IP: вебхук из облака
// и вебхук с домашнего NAT не должны мешать друг другу.

const MAX_WEBHOOKS_PER_SERVER = 20
const MAX_WEBHOOK_POST_LENGTH = 4000

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function tokenMatches(storedHash: string, token: string): boolean {
  const a = Buffer.from(storedHash, 'hex')
  const b = Buffer.from(sha256(token), 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

function newToken(): string {
  return `tvwh_${randomBytes(24).toString('base64url')}`
}

// Схема URL проверяется заранее, а доказательство владения локальным файлом —
// только после появления botUserId: подпись привязана именно к боту вебхука.
function hasAllowedAvatarScheme(value: string): boolean {
  return value.startsWith('https://') || value.startsWith('/uploads/')
}

class InvalidWebhookAvatarError extends Error {}

// «Вебхук уже отозван» изнутри транзакции — чтобы отличить гонку двух отзыва от
// прочих ошибок БД и отдать понятные 409, а не 500.
class WebhookAlreadyRevokedError extends Error {}

function acceptWebhookAvatarUrl(value: string, botUserId: string, current: string | null): string | null {
  if (value.startsWith('https://')) return value
  if (value.startsWith('/uploads/')) return acceptUploadUrl(value, botUserId, current)
  return null
}

// Имя бота в общей таблице пользователей: короткое, уникальное, без кириллицы
// и пробелов. Коллизия с настоящим ником возможна теоретически — повторяем.
function botUsername(): string {
  return `webhook_${randomBytes(4).toString('hex')}`
}

export async function webhookRoutes(app: FastifyInstance) {
  // Создать вебхук: владелец или админ сообщества. Токен возвращается один раз.
  app.post(
    '/servers/:serverId/webhooks',
    { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const user = await requireActiveUser(request, reply)
      if (!user) return
      const { serverId } = request.params as { serverId: string }
      if (!(await canManageServer(user, serverId))) {
        return reply.code(403).send({ error: 'Недостаточно прав' })
      }

      const body = (request.body ?? {}) as { name?: unknown; discussionId?: unknown; avatarUrl?: unknown }
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      const discussionId = typeof body.discussionId === 'string' ? body.discussionId : ''
      const avatarUrl = typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() : null
      if (name.length < 1 || name.length > 80) {
        return reply.code(400).send({ error: 'Имя вебхука — от 1 до 80 символов' })
      }
      if (!discussionId) return reply.code(400).send({ error: 'Укажите обсуждение для публикаций' })
      if (avatarUrl && avatarUrl.length > 500) {
        return reply.code(400).send({ error: 'Слишком длинная ссылка на аватар' })
      }
      if (avatarUrl && !hasAllowedAvatarScheme(avatarUrl)) {
        return reply.code(400).send({ error: 'Аватар: разрешены только https:// и /uploads/' })
      }

      const discussion = await prisma.discussion.findFirst({
        where: { id: discussionId, serverId },
        select: { id: true, title: true }
      })
      if (!discussion) return reply.code(404).send({ error: 'Обсуждение не найдено' })

      const active = await prisma.webhook.count({ where: { serverId, revokedAt: null } })
      if (active >= MAX_WEBHOOKS_PER_SERVER) {
        return reply.code(409).send({ error: `Не больше ${MAX_WEBHOOKS_PER_SERVER} вебхуков на сообщество` })
      }

      // Все шаги — одной транзакцией: раньше bot+аватар писались в своей tx, а
      // membership (:следующий шаг) и сам webhook — снаружи, и падение между ними
      // оставляло «осиротевшего» бота-участника без вебхука: его нельзя было ни
      // увидеть в списке, ни отозвать. Бот-пользователь: пароль сгенерирован и
      // никому не показывается — войти под этим аккаунтом нельзя, он существует
      // только чтобы автор поста был настоящей сущностью (муты, баны, упоминания).
      const token = newToken()
      let webhook: { id: string; createdAt: Date; botUserId: string }
      try {
        webhook = await prisma.$transaction(async (tx) => {
          const username = botUsername()
          const passwordHash = await hashPassword(randomBytes(24).toString('hex'))
          const bot = await tx.user.create({
            data: {
              username,
              usernameLower: normalizeUsername(username),
              displayName: name,
              avatarUrl: null,
              passwordHash,
              isBot: true
            },
            select: { id: true }
          })
          // Локальный аватар обязан нести HMAC владельца-бота. Проверяем proof
          // до записи avatarUrl; при отказе транзакция откатывает и самого бота.
          const acceptedAvatar = avatarUrl
            ? acceptWebhookAvatarUrl(avatarUrl, bot.id, null)
            : null
          if (avatarUrl && !acceptedAvatar) throw new InvalidWebhookAvatarError()
          if (acceptedAvatar) {
            await tx.user.update({ where: { id: bot.id }, data: { avatarUrl: acceptedAvatar } })
          }
          await tx.membership.create({ data: { userId: bot.id, serverId, role: 'member' } })
          return tx.webhook.create({
            data: {
              serverId,
              discussionId,
              name,
              tokenHash: sha256(token),
              avatarUrl: acceptedAvatar,
              botUserId: bot.id,
              createdBy: user.userId
            },
            select: { id: true, createdAt: true, botUserId: true }
          })
        })
      } catch (error) {
        if (error instanceof InvalidWebhookAvatarError) {
          return reply.code(400).send({ error: 'Аватар: разрешены только https:// и /uploads/ с подписью бота' })
        }
        // Имя бота в общей таблице может пересечься с существующим — это редкость,
        // пусть клиент повторит создание, а мы не перебираем имена в цикле с
        // половинчатыми записями.
        if ((error as { code?: string }).code === 'P2002') {
          return reply.code(409).send({ error: 'Не удалось создать бота вебхука, попробуйте ещё раз' })
        }
        throw error
      }

      await logAudit(
        serverId,
        user.userId,
        user.username,
        'webhook_create',
        'webhook',
        webhook.id,
        name
      )

      return reply.code(201).send({
        id: webhook.id,
        name,
        discussionId,
        discussionTitle: discussion.title,
        createdAt: webhook.createdAt,
        // Единственный показ токена: в базе остался только хеш.
        token
      })
    }
  )

  // Список активных вебхуков сообщества (токены не отдаются).
  app.get('/servers/:serverId/webhooks', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canManageServer(user, serverId))) {
      return reply.code(403).send({ error: 'Недостаточно прав' })
    }
    const rows = await prisma.webhook.findMany({
      where: { serverId, revokedAt: null },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        avatarUrl: true,
        discussionId: true,
        createdAt: true,
        discussion: { select: { title: true } }
      }
    })
    return reply.send({
      webhooks: rows.map((w) => ({
        id: w.id,
        name: w.name,
        avatarUrl: w.avatarUrl,
        discussionId: w.discussionId,
        discussionTitle: w.discussion.title,
        createdAt: w.createdAt
      }))
    })
  })

  // Отозвать: посты и бот-аккаунт остаются (историю не стираем), отправка
  // прекращается. Токен больше не проходит (revokedAt перечитывается на каждый
  // выстрел), а membership бота удаляется той же транзакцией — иначе в составе
  // навсегда оставалась «матрёшка»-участник, которую больше нельзя ни увидеть,
  // ни исключить из интерфейса.
  app.delete('/servers/:serverId/webhooks/:webhookId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, webhookId } = request.params as { serverId: string; webhookId: string }
    if (!(await canManageServer(user, serverId))) {
      return reply.code(403).send({ error: 'Недостаточно прав' })
    }
    const webhook = await prisma.webhook.findFirst({
      where: { id: webhookId, serverId, revokedAt: null },
      select: { id: true, name: true, botUserId: true }
    })
    if (!webhook) return reply.code(404).send({ error: 'Вебхук не найден' })
    try {
      await prisma.$transaction(async (tx) => {
        // updateMany, чтобы два одновременных отзыва не спорили за строку.
        const revoked = await tx.webhook.updateMany({
          where: { id: webhook.id, revokedAt: null },
          data: { revokedAt: new Date() }
        })
        if (revoked.count === 0) throw new WebhookAlreadyRevokedError()
        await tx.membership.deleteMany({ where: { userId: webhook.botUserId, serverId } })
      })
    } catch (error) {
      if (error instanceof WebhookAlreadyRevokedError) return reply.code(409).send({ error: 'Вебхук уже отозван' })
      throw error
    }
    // Сокетов у бота нет, но событие «доступ отозван» и очистка комнат — дешёвая
    // страховка на случай, если какой-то клиент успел представиться этим botUserId.
    ejectUserFromServer(webhook.botUserId, serverId, [])
    // Состав участников изменился (бота больше нет в membership) — список на клиентах
    // должен переехать, а не показывать «матрёшку» до перезагрузки страницы.
    emitToServer(serverId, 'server_structure_changed', { serverId })
    await logAudit(serverId, user.userId, user.username, 'webhook_revoke', 'webhook', webhook.id, webhook.name)
    return reply.send({ ok: true })
  })

  // Изменить вебхук: имя, аватар, целевое обсуждение и перенос в другое сообщество.
  // Токен не меняется — интеграции не придётся перенастраивать адрес.
  app.patch(
    '/servers/:serverId/webhooks/:webhookId',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const user = await requireActiveUser(request, reply)
      if (!user) return
      const { serverId, webhookId } = request.params as { serverId: string; webhookId: string }
      if (!(await canManageServer(user, serverId))) {
        return reply.code(403).send({ error: 'Недостаточно прав' })
      }

      const webhook = await prisma.webhook.findFirst({
        where: { id: webhookId, serverId, revokedAt: null },
        select: { id: true, name: true, serverId: true, discussionId: true, avatarUrl: true, botUserId: true }
      })
      if (!webhook) return reply.code(404).send({ error: 'Вебхук не найден' })

      const body = (request.body ?? {}) as {
        name?: unknown
        avatarUrl?: unknown
        discussionId?: unknown
        serverId?: unknown
      }

      // Перенос в другое сообщество: нужны права и там, иначе «перенос» был бы
      // способом закинуть бота в чужое пространство.
      let targetServerId = webhook.serverId
      if (body.serverId !== undefined) {
        if (typeof body.serverId !== 'string' || !body.serverId) {
          return reply.code(400).send({ error: 'Некорректное сообщество' })
        }
        if (body.serverId !== webhook.serverId) {
          if (!(await canManageServer(user, body.serverId))) {
            return reply.code(403).send({ error: 'Нет прав в целевом сообществе' })
          }
          const targetExists = await prisma.server.findUnique({
            where: { id: body.serverId },
            select: { id: true }
          })
          if (!targetExists) return reply.code(404).send({ error: 'Сообщество не найдено' })
          const active = await prisma.webhook.count({ where: { serverId: body.serverId, revokedAt: null } })
          if (active >= MAX_WEBHOOKS_PER_SERVER) {
            return reply.code(409).send({ error: `В том сообществе уже ${MAX_WEBHOOKS_PER_SERVER} вебхуков` })
          }
          targetServerId = body.serverId
        }
      }

      const targetDiscussionId =
        body.discussionId === undefined
          ? webhook.discussionId
          : typeof body.discussionId === 'string'
            ? body.discussionId
            : ''
      if (!targetDiscussionId) return reply.code(400).send({ error: 'Укажите обсуждение' })
      const discussion = await prisma.discussion.findFirst({
        where: { id: targetDiscussionId, serverId: targetServerId },
        select: { id: true, title: true }
      })
      if (!discussion) {
        return reply.code(404).send({ error: 'Обсуждение не найдено в выбранном сообществе' })
      }

      let name = webhook.name
      if (body.name !== undefined) {
        if (typeof body.name !== 'string') return reply.code(400).send({ error: 'Некорректное имя' })
        name = body.name.trim()
        if (name.length < 1 || name.length > 80) {
          return reply.code(400).send({ error: 'Имя вебхука — от 1 до 80 символов' })
        }
      }

      let avatarUrl = webhook.avatarUrl
      if (body.avatarUrl !== undefined) {
        if (body.avatarUrl === null) {
          avatarUrl = null
        } else if (typeof body.avatarUrl === 'string') {
          const trimmed = body.avatarUrl.trim()
          if (trimmed.length > 500) {
            return reply.code(400).send({ error: 'Слишком длинная ссылка на аватар' })
          }
          const accepted = trimmed
            ? acceptWebhookAvatarUrl(trimmed, webhook.botUserId, webhook.avatarUrl)
            : null
          if (trimmed && !accepted) {
            return reply.code(400).send({ error: 'Аватар: разрешены только https:// и /uploads/ с подписью бота' })
          }
          avatarUrl = accepted
        } else {
          return reply.code(400).send({ error: 'Некорректная ссылка на аватар' })
        }
      }

      await prisma.$transaction(async (tx) => {
        await tx.webhook.update({
          where: { id: webhook.id },
          data: { name, avatarUrl, discussionId: discussion.id, serverId: targetServerId }
        })
        // Имя и аватар бота — это и есть видимая подпись постов, меняем вместе.
        await tx.user.update({
          where: { id: webhook.botUserId },
          data: { displayName: name, avatarUrl }
        })
        if (targetServerId !== webhook.serverId) {
          await tx.membership.deleteMany({
            where: { userId: webhook.botUserId, serverId: webhook.serverId }
          })
          await tx.membership.upsert({
            where: { userId_serverId: { userId: webhook.botUserId, serverId: targetServerId } },
            create: { userId: webhook.botUserId, serverId: targetServerId, role: 'member' },
            update: {}
          })
        }
      })

      await logAudit(serverId, user.userId, user.username, 'webhook_update', 'webhook', webhook.id, name)
      if (targetServerId !== serverId) {
        await logAudit(targetServerId, user.userId, user.username, 'webhook_moved_in', 'webhook', webhook.id, name)
      }

      return reply.send({
        id: webhook.id,
        name,
        avatarUrl,
        discussionId: discussion.id,
        discussionTitle: discussion.title,
        serverId: targetServerId
      })
    }
  )

  // Публичная отправка. Авторизации нет — её заменяет пара id+token в адресе.
  // Лимит считается на вебхук: один шумный интегратор не расходует квоту соседей.
  app.post(
    '/api/v1/webhooks/:webhookId/:token',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (req: { params?: unknown; ip?: string }) => {
            const params = (req.params as { webhookId?: string } | undefined) ?? {}
            const id = String(params.webhookId ?? '')
            // Квоту считаем на пару «вебхук + IP вызывающего», а не только по id:
            // id не секрет (он в адресе интеграции и её логах), и без привязки к
            // вызывающему посторонний 30 мусорными запросами в минуту выбивал бы
            // квоту легитимного вебхука. Разные вебхуки и разные источники друг
            // другу по-прежнему не мешают.
            return `webhook:${id}:${String(req.ip ?? '')}`
          }
        }
      }
    },
    async (request, reply) => {
      const { webhookId, token } = request.params as { webhookId: string; token: string }
      const webhook = await prisma.webhook.findUnique({
        where: { id: webhookId },
        select: {
          id: true,
          tokenHash: true,
          revokedAt: true,
          botUserId: true,
          botUser: { select: { bannedAt: true, bannedUntil: true } },
          discussionId: true,
          serverId: true,
          discussion: { select: { title: true } }
        }
      })
      // Один и тот же ответ на «нет такого» и «неверный токен»: не подсказываем,
      // какие id существуют.
      if (!webhook || !tokenMatches(webhook.tokenHash, token)) {
        return reply.code(404).send({ error: 'Вебхук не найден' })
      }
      if (webhook.revokedAt) return reply.code(410).send({ error: 'Вебхук отозван' })
      if (banActive(webhook.botUser)) {
        return reply.code(403).send({ error: 'Бот вебхука заблокирован' })
      }

      // Токен не заменяет членство и модерацию: после server ban membership
      // удаляется, поэтому старый интеграционный URL больше не создаёт посты.
      const [membership, ban] = await Promise.all([
        prisma.membership.findUnique({
          where: { userId_serverId: { userId: webhook.botUserId, serverId: webhook.serverId } },
          select: { id: true }
        }),
        isUserBanned(webhook.botUserId, webhook.serverId)
      ])
      if (!membership) return reply.code(403).send({ error: 'Бот вебхука не состоит в сообществе' })
      if (ban.banned) return reply.code(403).send({ error: 'Бот вебхука забанен в сообществе' })

      // Мют бота — это мют канала: владелец может приглушить интеграцию, не
      // отзывая токен.
      const mute = await isUserMuted(webhook.botUserId, webhook.serverId)
      if (mute.muted) return reply.code(403).send({ error: 'Вебхук заглушён в этом сообществе' })

      const body = (request.body ?? {}) as { content?: unknown; embed?: unknown }
      const content = typeof body.content === 'string' ? body.content.trim() : ''
      const parsed = validateEmbed(body.embed)
      if (parsed.error) return reply.code(400).send({ error: parsed.error })
      if (!content && !parsed.value) return reply.code(400).send({ error: 'Пустое сообщение' })
      if (content.length > MAX_WEBHOOK_POST_LENGTH) {
        return reply.code(400).send({ error: `Текст длиннее ${MAX_WEBHOOK_POST_LENGTH} символов` })
      }

      const post = await prisma.post.create({
        data: {
          discussionId: webhook.discussionId,
          authorId: webhook.botUserId,
          content,
          embed: parsed.value ? JSON.stringify(parsed.value) : null
        },
        select: { id: true }
      })
      await prisma.discussion.update({
        where: { id: webhook.discussionId },
        data: { updatedAt: new Date() }
      })
      // Упоминания и персональные push от вебхуков намеренно не рассылаются:
      // интеграция не должна будить людей без явного действия участника.
      emitToServer(webhook.serverId, 'discussion_activity', {
        serverId: webhook.serverId,
        discussionId: webhook.discussionId,
        title: webhook.discussion.title,
        authorId: webhook.botUserId
      })

      return reply.send({ ok: true, postId: post.id })
    }
  )
}

import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { canManageServer, isUserBanned } from '../lib/perms'
import { emitToServer, ejectUserFromServer, joinUserToServer } from '../lib/realtime'
import { deleteMediaRoom } from '../lib/mediaAdmin'
import { requireActiveUser } from '../lib/requireActiveUser'
import { acceptUploadUrl } from '../lib/attachment'
import { userWithLastSeenSelect } from '../lib/userSelect'
import { channelCardSelect } from '../lib/serverSelect'
import { filterVisibleChannels } from '../lib/channelAccess'

const ALLOWED_BANNER_FITS = new Set(['contain', 'cover', 'stretch'])

// Сообщество исчезло внутри транзакции join (владелец удалил его в тот же момент).
class JoinServerMissingError extends Error {}

// Сколько участников отдаём вместе со списком сообществ. Полный состав — отдельным
// запросом GET /servers/:id/members: иначе один большой сервер раздувал ответ
// /servers до мегабайтов на каждое открытие приложения.
export const MEMBERS_PREVIEW_LIMIT = 100

// Само сообщество: список, создание, настройки, передача владения, удаление.
// Каналы и категории — в channels.ts, участники и модерация — в members.ts,
// приглашения — в invites.ts.
export async function communityRoutes(app: FastifyInstance) {
  // Список серверов, в которых состоит пользователь (вместе с каналами).
  // Админ видит ВСЕ серверы — для модерации.
  app.get('/servers', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    if (isAdmin(user)) {
      const servers = await prisma.server.findMany({
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          description: true,
          avatarUrl: true,
          bannerUrl: true,
          bannerFit: true,
          ownerId: true,
          rules: true,
          onboardingEnabled: true,
          isDiscoverable: true,
          categories: {
            orderBy: { position: 'asc' }
          },
          channels: {
            select: channelCardSelect,
            orderBy: { createdAt: 'asc' }
          },
          memberships: {
            orderBy: { joinedAt: 'asc' },
            take: MEMBERS_PREVIEW_LIMIT,
            select: { role: true, rulesAccepted: true, user: { select: userWithLastSeenSelect } }
          },
          _count: { select: { memberships: true } }
        }
      })
      return reply.send({
        servers: servers.map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          avatarUrl: s.avatarUrl,
          bannerUrl: s.bannerUrl,
          bannerFit: s.bannerFit,
          ownerId: s.ownerId,
          rules: s.rules,
          onboardingEnabled: s.onboardingEnabled,
          isDiscoverable: s.isDiscoverable,
          categories: s.categories,
          channels: s.channels,
          memberCount: s._count.memberships,
          // Админ может управлять любым сервером: отдельная роль ему не нужна.
          myRole: s.ownerId === user.userId ? 'owner' : 'admin',
          members: s.memberships.map((m) => ({ ...m.user, role: m.user.id === s.ownerId ? 'owner' : m.role, rulesAccepted: m.rulesAccepted }))
        }))
      })
    }

    const memberships = await prisma.membership.findMany({
      where: { userId: user.userId },
      orderBy: { joinedAt: 'asc' },
      select: {
        role: true,
        server: {
          select: {
            id: true,
            name: true,
            description: true,
            avatarUrl: true,
            bannerUrl: true,
            bannerFit: true,
            ownerId: true,
            rules: true,
            onboardingEnabled: true,
            isDiscoverable: true,
            categories: {
              orderBy: { position: 'asc' }
            },
            channels: {
              select: channelCardSelect,
              orderBy: { createdAt: 'asc' }
            },
            memberships: {
              orderBy: { joinedAt: 'asc' },
              take: MEMBERS_PREVIEW_LIMIT,
              select: { role: true, rulesAccepted: true, user: { select: userWithLastSeenSelect } }
            },
            _count: { select: { memberships: true } }
          }
        }
      }
    })

    return reply.send({
      servers: memberships.map((m) => {
        // Роль берём из собственного membership-а в этом же запросе: в предпросмотре
        // участников текущего пользователя может уже не быть (он вступил позже первых ста).
        const myRole = m.role as 'owner' | 'admin' | 'moderator' | 'member'
        const isMod = m.server.ownerId === user.userId || myRole === 'admin' || myRole === 'moderator'

        return {
          id: m.server.id,
          name: m.server.name,
          description: m.server.description,
          avatarUrl: m.server.avatarUrl,
          bannerUrl: m.server.bannerUrl,
          bannerFit: m.server.bannerFit,
          ownerId: m.server.ownerId,
          rules: m.server.rules,
          onboardingEnabled: m.server.onboardingEnabled,
          isDiscoverable: m.server.isDiscoverable,
          categories: m.server.categories,
          channels: isMod ? m.server.channels : m.server.channels.filter(c => !c.isPrivate),
          memberCount: m.server._count.memberships,
          myRole: m.server.ownerId === user.userId ? 'owner' : myRole,
          members: m.server.memberships.map((mm) => ({
            ...mm.user,
            role: mm.user.id === m.server.ownerId ? 'owner' : mm.role,
            rulesAccepted: mm.rulesAccepted
          }))
        }
      })
    })
  })

  // Создать сообщество с текстовым каналом «Общий чат» и членством владельца.
  app.post('/servers', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { name } = (request.body ?? {}) as { name?: string }
    const trimmed = (name ?? '').trim()
    if (trimmed.length < 2) return reply.code(400).send({ error: 'Название — минимум 2 символа' })

    const server = await prisma.server.create({
      data: {
        name: trimmed.slice(0, 80),
        ownerId: user.userId,
        discussions: { create: [{ title: 'Общий чат', authorId: user.userId }] },
        memberships: { create: [{ userId: user.userId }] }
      },
      select: {
        id: true,
        name: true,
        description: true,
        avatarUrl: true,
        bannerUrl: true,
        bannerFit: true,
        rules: true,
        onboardingEnabled: true,
        isDiscoverable: true,
        categories: true,
        channels: { select: channelCardSelect }
      }
    })
    joinUserToServer(user.userId, server.id)
    return reply.code(201).send({ server })
  })

  // Удалить сервер (только владелец). Каскадом удаляются каналы, сообщения, участники, приглашения.
  app.delete('/servers/:serverId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { serverId } = request.params as { serverId: string }
    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: {
        ownerId: true,
        channels: { select: { id: true } },
        memberships: { select: { userId: true } }
      }
    })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (server.ownerId !== user.userId && !isAdmin(user))
      return reply.code(403).send({ error: 'Удалять может только владелец' })

    await prisma.server.delete({ where: { id: serverId } })
    const channelIds = server.channels.map((channel) => channel.id)
    server.memberships.forEach((membership) => ejectUserFromServer(membership.userId, serverId, channelIds))
    await Promise.all([...channelIds, `spatial:${serverId}`].map(deleteMediaRoom))
    return reply.send({ ok: true })
  })

  // Переименовать сервер (только владелец или админ)
  app.patch('/servers/:serverId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    const { name, description, avatarUrl, bannerUrl, bannerFit, onboardingEnabled, isDiscoverable, rules } = (request.body ?? {}) as {
      name?: string
      description?: string | null
      avatarUrl?: string | null
      bannerUrl?: string | null
      bannerFit?: string
      onboardingEnabled?: boolean
      isDiscoverable?: boolean
      rules?: string | null
    }

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: { ownerId: true, avatarUrl: true, bannerUrl: true }
    })
    if (!server) return reply.code(404).send({ error: 'Сервер не найден' })
    if (!(await canManageServer(user, serverId)))
      return reply.code(403).send({ error: 'Недостаточно прав' })

    // Тип от Prisma, а не any: опечатка в имени поля иначе компилируется молча
    // и запрос просто ничего не меняет — сообщить об этом уже некому.
    const updateData: Prisma.ServerUpdateInput = {}
    if (typeof name === 'string') {
      const trimmed = name.trim()
      if (trimmed.length >= 2) updateData.name = trimmed.slice(0, 80)
    }
    if (description !== undefined) {
      if (description !== null && (typeof description !== 'string' || description.length > 1000))
        return reply.code(400).send({ error: 'Описание слишком длинное' })
      updateData.description = description
    }
    // Картинки: null — убрать; неизменённое значение — оставить; новый url — только
    // с подписью загрузки (?u= из ответа /upload), чужой файл поставить нельзя.
    if (avatarUrl !== undefined) {
      const next = avatarUrl ? acceptUploadUrl(avatarUrl, user.userId, server.avatarUrl) : null
      if (avatarUrl && !next) return reply.code(400).send({ error: 'Недопустимый адрес картинки' })
      updateData.avatarUrl = next
    }
    if (bannerUrl !== undefined) {
      const next = bannerUrl ? acceptUploadUrl(bannerUrl, user.userId, server.bannerUrl) : null
      if (bannerUrl && !next) return reply.code(400).send({ error: 'Недопустимый адрес картинки' })
      updateData.bannerUrl = next
    }
    if (bannerFit !== undefined) {
      if (!ALLOWED_BANNER_FITS.has(bannerFit))
        return reply.code(400).send({ error: 'Недопустимый режим обложки' })
      updateData.bannerFit = bannerFit
    }
    if (typeof onboardingEnabled === 'boolean') updateData.onboardingEnabled = onboardingEnabled
    // Открытость (глобальный поиск + вступление без кода) — тоже настройка сообщества:
    // закрыть его можно в один клик, открыть обратно — тоже.
    if (typeof isDiscoverable === 'boolean') updateData.isDiscoverable = isDiscoverable
    // В схеме rules — String с умолчанием "", а не String?. «Убрать правила» приходит
    // как null, и без приведения к пустой строке Prisma падала бы уже в рантайме:
    // под `any` эта несостыковка не была видна вообще.
    if (rules !== undefined) {
      if (rules !== null && (typeof rules !== 'string' || rules.length > 20_000))
        return reply.code(400).send({ error: 'Правила слишком длинные' })
      updateData.rules = rules ?? ''
    }

    if (Object.keys(updateData).length > 0) {
      const updated = await prisma.server.update({
        where: { id: serverId },
        data: updateData,
        select: { id: true, name: true, description: true, avatarUrl: true, bannerUrl: true, bannerFit: true, onboardingEnabled: true, isDiscoverable: true, rules: true }
      })
      emitToServer(serverId, 'server_updated', { serverId, ...updated })
      return reply.send({ server: updated })
    }
    return reply.send({ ok: true })
  })

  // Вступить в ОТКРЫТОЕ сообщество (isDiscoverable) в один клик, без кода приглашения —
  // путь из глобального поиска. Закрытые сюда не пускаем: у них вход только по коду
  // (POST /invites/:code/join). Ответ — тот же payload полного сервера, что у инвайта,
  // чтобы клиент после reloadServers сразу открывал сообщество.
  app.post('/servers/:serverId/join', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { serverId } = request.params as { serverId: string }
    const banCheck = await isUserBanned(user.userId, serverId)
    if (banCheck.banned) return reply.code(403).send({ error: 'Вы забанены в этом сообществе' })

    // Открытость читаем и вставляем ОДНОЙ транзакцией под блокировкой строки
    // (FOR UPDATE): между читкой isDiscoverable и записью membership админ мог
    // успеть закрыть сообщество — раньше join всё равно проходил. Блокировка
    // сериализует нас с PATCH настроек: коммит открывателя виден следом идущему,
    // коммит закрывателя ждёт уже состоявшуюся вставку.
    let existed = false
    const joined = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; isDiscoverable: boolean }[]>`
        SELECT id, "isDiscoverable" FROM "Server" WHERE id = ${serverId} FOR UPDATE
      `
      const row = rows[0]
      if (!row) throw new JoinServerMissingError()
      if (!row.isDiscoverable) return false
      try {
        await tx.membership.create({ data: { userId: user.userId, serverId } })
      } catch (err) {
        // P2002 (@@unique([userId, serverId])) — параллельный повторный клик ОДНОГО И ТОГО ЖЕ
        // пользователя. Он и так уже вступает — идемпотентный успех (как в инвайте).
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err
        existed = true
      }
      return true
    }).catch((err: unknown) => {
      if (err instanceof JoinServerMissingError) return 'missing' as const
      throw err
    })
    if (joined === 'missing') return reply.code(404).send({ error: 'Сообщество не найдено' })
    if (!joined) return reply.code(403).send({ error: 'Это закрытое сообщество — вход по коду приглашения' })

    const existingMember = existed
      ? await prisma.membership.findUnique({
          where: { userId_serverId: { userId: user.userId, serverId } },
          select: { role: true }
        })
      : null
    // И уже участнику тоже: повтор безвреден, а сокет, пропустивший вход, так догонит комнату.
    joinUserToServer(user.userId, serverId)

    const full = await prisma.server.findUnique({
      where: { id: serverId },
      select: {
        id: true,
        ownerId: true,
        name: true,
        description: true,
        avatarUrl: true,
        bannerUrl: true,
        bannerFit: true,
        rules: true,
        onboardingEnabled: true,
        isDiscoverable: true,
        categories: true,
        channels: { select: channelCardSelect, orderBy: { createdAt: 'asc' } }
      }
    })
    if (!full) return reply.code(404).send({ error: 'Сообщество не найдено' })
    const membershipRole = existingMember?.role ?? (await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } },
      select: { role: true },
    }))?.role ?? null
    const { ownerId, ...serverPayload } = full
    return reply.send({
      server: {
        ...serverPayload,
        channels: filterVisibleChannels(full.channels, user, ownerId, membershipRole),
      },
    })
  })

  // Передача прав владельца
  app.post('/servers/:serverId/transfer-owner', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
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

  // Принять правила сервера
  app.post('/servers/:serverId/accept-rules', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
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
}

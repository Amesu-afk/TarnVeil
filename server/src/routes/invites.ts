import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { canManageServer, isUserBanned, logAudit } from '../lib/perms'
import { requireActiveUser } from '../lib/requireActiveUser'
import { channelCardSelect } from '../lib/serverSelect'
import { filterVisibleChannels } from '../lib/channelAccess'
import { joinUserToServer } from '../lib/realtime'

// Сигнал "инвайт исчерпан именно в этот момент" — отличить от прочих ошибок внутри транзакции.
class InviteExhaustedError extends Error {}

export async function inviteRoutes(app: FastifyInstance) {
  // Создать приглашение в сервер (только участник) — возвращает короткий код
  app.post('/servers/:serverId/invites', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { serverId } = request.params as { serverId: string }
    const { maxUses, expiresIn } = (request.body ?? {}) as { maxUses?: number, expiresIn?: number }
    // Отрицательные/дробные значения раньше проходили в Prisma: maxUses: -5
    // превращался в 0 («бессрочный»), expiresIn: -1 — в уже протухший инвайт.
    const uses = maxUses === undefined ? 0 : maxUses
    if (!Number.isInteger(uses) || uses < 0 || uses > 10_000)
      return reply.code(400).send({ error: 'Некорректное число использований' })
    const expires = expiresIn === undefined ? 0 : expiresIn
    if (!Number.isInteger(expires) || expires < 0 || expires > 365 * 24 * 60 * 60)
      return reply.code(400).send({ error: 'Некорректный срок действия' })

    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId } }
    })
    if (!member && !isAdmin(user)) return reply.code(403).send({ error: 'Ты не участник этого сервера' })

    const code = randomBytes(6).toString('base64url').slice(0, 8)
    const expiresAt = expires ? new Date(Date.now() + expires * 1000) : null
    await prisma.invite.create({ data: { code, serverId, createdBy: user.userId, maxUses: uses, expiresAt } })
    return reply.code(201).send({ code })
  })

  // Список приглашений сообщества (только владелец/админ). Без него модератор
  // физически не видит, какие коды живы, и «отозвать инвайт» было бы невозможным
  // обещанием: код, созданный выбанутым участником, жил до удаления сервера.
  app.get('/servers/:serverId/invites', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canManageServer(user, serverId))) {
      return reply.code(403).send({ error: 'Недостаточно прав' })
    }
    const invites = await prisma.invite.findMany({
      where: { serverId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        code: true,
        maxUses: true,
        uses: true,
        expiresAt: true,
        createdAt: true,
        createdBy: true
      }
    })
    // createdBy — обычный String без Prisma-отношения (добавлять его = миграция),
    // поэтому имена создателей достаем одним точечным запросом по уникальным id.
    const creatorIds = Array.from(new Set(invites.map((i) => i.createdBy)))
    const creators = creatorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: creatorIds } },
          select: { id: true, username: true, displayName: true }
        })
      : []
    const byId = new Map(creators.map((c) => [c.id, c]))
    return reply.send({
      invites: invites.map((i) => ({ ...i, creator: byId.get(i.createdBy) ?? null }))
    })
  })

  // Отозвать приглашение. updateMany с serverId в WHERE: чужой код того же вида
  // из другого сообщества удалён быть не может в принципе.
  app.delete('/servers/:serverId/invites/:code', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId, code } = request.params as { serverId: string; code: string }
    if (!(await canManageServer(user, serverId))) {
      return reply.code(403).send({ error: 'Недостаточно прав' })
    }
    const invite = await prisma.invite.findFirst({ where: { code, serverId }, select: { code: true } })
    if (!invite) return reply.code(404).send({ error: 'Приглашение не найдено' })
    await prisma.invite.deleteMany({ where: { code, serverId } })
    await logAudit(serverId, user.userId, user.username, 'invite_revoke', 'invite', invite.code, invite.code)
    return reply.send({ ok: true })
  })

  // Что это за приглашение — БЕЗ вступления. Нужно карточке приглашения в переписке:
  // получатель должен видеть, куда его зовут, до того как согласится. Отдаём ровно то,
  // что и так видно на странице вступления (имя, описание, аватар, сколько участников),
  // и состояние — иначе карточка предлагала бы «Присоединиться» к протухшему коду.
  app.get('/invites/:code', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { code } = request.params as { code: string }
    const invite = await prisma.invite.findUnique({
      where: { code },
      select: {
        code: true,
        maxUses: true,
        uses: true,
        expiresAt: true,
        server: {
          select: {
            id: true,
            name: true,
            description: true,
            avatarUrl: true,
            _count: { select: { memberships: true } }
          }
        }
      }
    })
    if (!invite) return reply.code(404).send({ error: 'Приглашение не найдено' })

    const expired = Boolean(invite.expiresAt && invite.expiresAt < new Date())
    const exhausted = invite.maxUses > 0 && invite.uses >= invite.maxUses
    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId: invite.server.id } },
      select: { id: true }
    })
    // Бан не раскрываем отдельным состоянием: сам факт «тебя тут забанили» посторонним
    // сообщать незачем, а при попытке вступить /join честно откажет.
    return reply.send({
      code: invite.code,
      state: expired ? 'expired' : exhausted ? 'exhausted' : 'ok',
      alreadyMember: Boolean(member),
      server: {
        id: invite.server.id,
        name: invite.server.name,
        description: invite.server.description,
        avatarUrl: invite.server.avatarUrl,
        members: invite.server._count.memberships
      }
    })
  })

  // Вступить в сервер по коду приглашения (идемпотентно)
  app.post('/invites/:code/join', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { code } = request.params as { code: string }
    const invite = await prisma.invite.findUnique({ where: { code } })
    if (!invite) return reply.code(404).send({ error: 'Приглашение не найдено' })

    if (invite.expiresAt && invite.expiresAt < new Date()) return reply.code(403).send({ error: 'Приглашение истекло' })
    if (invite.maxUses > 0 && invite.uses >= invite.maxUses) return reply.code(403).send({ error: 'Приглашение больше недоступно' })

    const banCheck = await isUserBanned(user.userId, invite.serverId)
    if (banCheck.banned) return reply.code(403).send({ error: 'Вы забанены в этом сообществе' })

    const existingMember = await prisma.membership.findUnique({ where: { userId_serverId: { userId: user.userId, serverId: invite.serverId } } })
    if (!existingMember) {
      // Инвайт "занимаем" и membership создаём одной интерактивной транзакцией — раньше это была
      // array-форма $transaction, которая просто группирует два запроса, но НЕ переисполняет
      // проверку лимита (строка выше) в момент записи: два параллельных запроса оба читают
      // invite.uses ДО инкремента, оба проходят проверку и оба увеличивают uses — лимит превышается.
      // updateMany с условием в WHERE — атомарная проверка-и-инкремент одним запросом на стороне БД
      // (тот же приём используется для punishments в members.ts и для resolve в reports.ts).
      // maxUses здесь константа с момента создания инвайта (ни один роут его не меняет) — безопасно
      // использовать уже прочитанное значение как литерал; гонка была только по uses, а её проверяет
      // живой предикат `uses < invite.maxUses` в самой БД, а не значение из памяти.
      try {
        await prisma.$transaction(async (tx) => {
          let alreadyMember = false
          try {
            await tx.membership.create({ data: { userId: user.userId, serverId: invite.serverId } })
          } catch (err) {
            // P2002 (@@unique([userId, serverId])) — параллельный повторный клик ОДНОГО И ТОГО ЖЕ
            // пользователя. Он и так уже вступает — идемпотентный успех, invite.uses не трогаем.
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
              alreadyMember = true
            } else {
              throw err
            }
          }
          if (!alreadyMember) {
            const now = new Date()
            const consumed = await tx.invite.updateMany({
              where: {
                code,
                // Оба лимита проверяются живыми предикатами внутри транзакции:
                // и протухание между пре-чеком и коммитом, и параллельная uses-гонка.
                AND: [
                  { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
                  ...(invite.maxUses > 0 ? [{ uses: { lt: invite.maxUses } }] : [])
                ]
              },
              data: { uses: { increment: 1 } }
            })
            // Лимит исчерпан (или срок истёк) ДРУГИМ параллельным запросом, пока мы
            // создавали membership — откатываем ВСЮ транзакцию, включая его.
            if (consumed.count === 0) throw new InviteExhaustedError()
          }
        })
      } catch (err) {
        if (err instanceof InviteExhaustedError) return reply.code(403).send({ error: 'Приглашение больше недоступно' })
        throw err
      }
    }
    // И уже участнику тоже: повтор безвреден, а сокет, пропустивший вход, так догонит комнату.
    joinUserToServer(user.userId, invite.serverId)

    const server = await prisma.server.findUnique({
      where: { id: invite.serverId },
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
        categories: true,
        channels: { select: channelCardSelect, orderBy: { createdAt: 'asc' } }
      }
    })
    if (!server) return reply.code(404).send({ error: 'Сообщество не найдено' })
    // existingMember мог быть null до транзакции (в том числе при гонке P2002),
    // поэтому для только что вступившего читаем актуальную роль отдельно.
    const membershipRole = existingMember?.role ?? (await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId: invite.serverId } },
      select: { role: true },
    }))?.role ?? null
    const { ownerId, ...serverPayload } = server
    return reply.send({
      server: {
        ...serverPayload,
        channels: filterVisibleChannels(server.channels, user, ownerId, membershipRole),
      },
    })
  })
}

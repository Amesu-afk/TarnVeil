import type { FastifyInstance } from 'fastify'
import { normalizeUsername } from '../lib/auth'
import { prisma } from '../lib/prisma'
import { emitToUser } from '../lib/realtime'
import { isBlocked } from '../lib/blocks'
import { purgeDmConversation } from '../lib/dmCleanup'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userWithPresenceSelect } from '../lib/userSelect'

export async function friendsRoutes(app: FastifyInstance) {
  // Список друзей (принятые дружбы) — отдаём «другого» участника пары
  app.get('/friends', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const rows = await prisma.friendship.findMany({
      where: {
        status: 'accepted',
        OR: [{ requesterId: user.userId }, { addresseeId: user.userId }]
      },
      select: {
        requester: { select: userWithPresenceSelect },
        addressee: { select: userWithPresenceSelect }
      }
    })
    const friends = rows.map((r) => (r.requester.id === user.userId ? r.addressee : r.requester))
    return reply.send({ friends })
  })

  // Входящие и исходящие заявки (pending)
  app.get('/friends/requests', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const [incoming, outgoing] = await Promise.all([
      prisma.friendship.findMany({
        where: { status: 'pending', addresseeId: user.userId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, requester: { select: userWithPresenceSelect } }
      }),
      prisma.friendship.findMany({
        where: { status: 'pending', requesterId: user.userId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, addressee: { select: userWithPresenceSelect } }
      })
    ])
    return reply.send({
      incoming: incoming.map((r) => ({ id: r.id, user: r.requester })),
      outgoing: outgoing.map((r) => ({ id: r.id, user: r.addressee }))
    })
  })

  // Отправить заявку по нику
  app.post('/friends/requests', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const { username } = (request.body ?? {}) as { username?: string }
    const name = (username ?? '').trim()
    if (!name) return reply.code(400).send({ error: 'Укажи имя пользователя' })

    // По нормализованному логину: имена уникальны без учёта регистра, поэтому требовать
    // от человека попасть в регистр символ в символ незачем — «Alice» и «alice» это один
    // и тот же адресат.
    const target = await prisma.user.findUnique({
      where: { usernameLower: normalizeUsername(name) },
      select: userWithPresenceSelect
    })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (target.id === user.userId) return reply.code(400).send({ error: 'Нельзя добавить самого себя' })

    // Блокировка (в любую сторону) — заявку отправить нельзя.
    if (await isBlocked(user.userId, target.id)) {
      return reply.code(403).send({ error: 'Действие недоступно' })
    }

    // Общий потолок исходящих заявок (L7, аудит 2026-11-29): на одного
    // получателя спам структурно невозможен (на пару ровно одна строка,
    // повтор отвечает 400 — см. транзакцию ниже), а вот рассылка «в никуда»
    // по тысячам логинов тратит глобальную квоту 600/мин и раздувает список
    // входящих жертв. 200 висящих — щедрый запас для реального общения.
    const capRaw = Number(process.env.MAX_PENDING_FRIEND_REQUESTS)
    const pendingCap = Number.isSafeInteger(capRaw) && capRaw > 0 ? capRaw : 200
    const pendingTotal = await prisma.friendship.count({
      where: { status: 'pending', requesterId: user.userId }
    })
    if (pendingTotal >= pendingCap) {
      return reply.code(429).send({ error: 'Слишком много непринятых заявок — удалите старые' })
    }

    // Уже есть дружба/заявка в любую сторону? Проверка и создание — в Serializable-
    // транзакции: два одновременных встречных запроса иначе создавали по строке
    // (уникальность стоит только на направление). Проигравшая транзакция (P2034)
    // повторяется, видит уже созданную встречную заявку и принимает её.
    type Outcome = { code: number; body: Record<string, unknown>; accepted?: boolean; created?: boolean }
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await prisma.$transaction(
          async (tx): Promise<Outcome> => {
            const existing = await tx.friendship.findFirst({
              where: {
                OR: [
                  { requesterId: user.userId, addresseeId: target.id },
                  { requesterId: target.id, addresseeId: user.userId }
                ]
              }
            })
            if (existing) {
              if (existing.status === 'accepted') return { code: 400, body: { error: 'Вы уже друзья' } }
              // Встречная заявка от него — сразу принимаем (как в Discord)
              if (existing.addresseeId === user.userId) {
                await tx.friendship.update({ where: { id: existing.id }, data: { status: 'accepted' } })
                return { code: 200, body: { status: 'accepted' }, accepted: true }
              }
              return { code: 400, body: { error: 'Заявка уже отправлена' } }
            }
            await tx.friendship.create({ data: { requesterId: user.userId, addresseeId: target.id } })
            return { code: 201, body: { status: 'pending' }, created: true }
          },
          { isolationLevel: 'Serializable' }
        )
        if (result.accepted) {
          emitToUser(target.id, 'friend_update', {})
          emitToUser(user.userId, 'friend_update', {})
        }
        if (result.created) emitToUser(target.id, 'friend_request', { from: user.username })
        return reply.code(result.code).send(result.body)
      } catch (error) {
        // Конфликт сериализации: повторяем чтение — второй запрос увидит первую заявку.
        const code = (error as { code?: string }).code
        if (code === 'P2034' && attempt < 3) continue
        // Гонка двух одинаковых кликов дошла до уникального индекса: правило
        // «одна заявка на пару» уже держится БД — отвечаем тем же 400, что и
        // повтор без гонки, вместо 500.
        if (code === 'P2002') return reply.code(400).send({ error: 'Заявка уже отправлена' })
        throw error
      }
    }
  })

  // Принять заявку (только адресат)
  app.post('/friends/requests/:id/accept', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const fr = await prisma.friendship.findUnique({ where: { id } })
    if (!fr || fr.status !== 'pending' || fr.addresseeId !== user.userId) {
      return reply.code(404).send({ error: 'Заявка не найдена' })
    }
    await prisma.friendship.update({ where: { id }, data: { status: 'accepted' } })
    emitToUser(fr.requesterId, 'friend_update', {})
    emitToUser(fr.addresseeId, 'friend_update', {})
    return reply.send({ ok: true })
  })

  // Отклонить (адресат) или отменить (отправитель) заявку
  app.delete('/friends/requests/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const fr = await prisma.friendship.findUnique({ where: { id } })
    if (!fr || fr.status !== 'pending' || (fr.addresseeId !== user.userId && fr.requesterId !== user.userId)) {
      return reply.code(404).send({ error: 'Заявка не найдена' })
    }
    await prisma.friendship.delete({ where: { id } })
    emitToUser(fr.requesterId, 'friend_update', {})
    emitToUser(fr.addresseeId, 'friend_update', {})
    return reply.send({ ok: true })
  })

  // Мои персональные ники для друзей: { [targetId]: nickname } — видны только мне
  app.get('/friends/nicknames', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const rows = await prisma.friendNickname.findMany({
      where: { ownerId: user.userId },
      select: { targetId: true, nickname: true }
    })
    const nicknames: Record<string, string> = {}
    for (const r of rows) nicknames[r.targetId] = r.nickname
    return reply.send({ nicknames })
  })

  // Поставить/сменить/убрать (пустая строка = убрать) персональный ник другу
  app.post('/friends/nickname', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId, nickname } = (request.body ?? {}) as { userId?: string; nickname?: string }
    const targetId = (userId ?? '').trim()
    if (!targetId) return reply.code(400).send({ error: 'Не указан пользователь' })
    if (targetId === user.userId) return reply.code(400).send({ error: 'Нельзя задать ник себе' })
    const nick = (nickname ?? '').trim().slice(0, 32)

    // Ник можно ставить только друзьям (приватная подпись собеседника)
    const friendship = await prisma.friendship.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { requesterId: user.userId, addresseeId: targetId },
          { requesterId: targetId, addresseeId: user.userId }
        ]
      }
    })
    if (!friendship) return reply.code(404).send({ error: 'Это не ваш друг' })

    if (!nick) {
      await prisma.friendNickname.deleteMany({ where: { ownerId: user.userId, targetId } })
      return reply.send({ ok: true, nickname: null })
    }
    await prisma.friendNickname.upsert({
      where: { ownerId_targetId: { ownerId: user.userId, targetId } },
      create: { ownerId: user.userId, targetId, nickname: nick },
      update: { nickname: nick }
    })
    return reply.send({ ok: true, nickname: nick })
  })

  // Удалить друга
  app.delete('/friends/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    const fr = await prisma.friendship.findFirst({
      where: {
        status: 'accepted',
        OR: [
          { requesterId: user.userId, addresseeId: userId },
          { requesterId: userId, addresseeId: user.userId }
        ]
      }
    })
    if (!fr) return reply.code(404).send({ error: 'Такого друга нет' })
    await prisma.friendship.delete({ where: { id: fr.id } })
    await purgeDmConversation(user.userId, userId)
    emitToUser(userId, 'friend_update', {})
    emitToUser(user.userId, 'friend_update', {})
    return reply.send({ ok: true })
  })
}

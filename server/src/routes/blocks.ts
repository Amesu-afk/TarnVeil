import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { emitToUser, endCallsBetween } from '../lib/realtime'
import { purgeDmConversation } from '../lib/dmCleanup'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userCardSelect } from '../lib/userSelect'
import { blockedIdsFor } from '../lib/blocks'
import { refreshPresenceBlocks } from '../socket/presence'


export async function blocksRoutes(app: FastifyInstance) {
  // Список заблокированных мной пользователей — для экрана «Приватность».
  // Плюс `ids`: те, с кем блокировка есть в ЛЮБУЮ сторону. Карточки тех, кто закрылся
  // от нас, показывать негде и незачем, а вот знать их id клиенту нужно — иначе
  // индикатор непрочитанного зажигался бы от постов, которых он не покажет.
  app.get('/blocks', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const [rows, ids] = await Promise.all([
      prisma.block.findMany({
        where: { blockerId: user.userId },
        orderBy: { createdAt: 'desc' },
        select: { blocked: { select: userCardSelect } }
      }),
      blockedIdsFor(user.userId)
    ])
    return reply.send({ blocked: rows.map((r) => r.blocked), ids })
  })

  // Заблокировать пользователя. Заодно убираем дружбу и заявки в обе стороны —
  // заблокированный не должен оставаться в списке друзей.
  app.post('/blocks/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя заблокировать себя' })

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })

    await prisma.block.upsert({
      where: { blockerId_blockedId: { blockerId: user.userId, blockedId: userId } },
      create: { blockerId: user.userId, blockedId: userId },
      update: {}
    })
    await prisma.friendship.deleteMany({
      where: {
        OR: [
          { requesterId: user.userId, addresseeId: userId },
          { requesterId: userId, addresseeId: user.userId }
        ]
      }
    })
    await purgeDmConversation(user.userId, userId)
    // Идущий разговор блокировка обязана прервать сама: иначе «запретить звонки»
    // вступает в силу только после того, как собеседник положит трубку.
    endCallsBetween(user.userId, userId)
    emitToUser(userId, 'friend_update', {})
    emitToUser(user.userId, 'friend_update', {})
    // Presence в общих сообществах: заблокированные перестают видеть друг друга.
    await refreshPresenceBlocks(user.userId, userId)
    return reply.send({ ok: true })
  })

  // Разблокировать
  app.delete('/blocks/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    await prisma.block.deleteMany({ where: { blockerId: user.userId, blockedId: userId } })
    // Только себе (на все свои устройства): разблокированному об этом знать неоткуда,
    // а список блокировок на клиенте обновляется именно по этому событию.
    emitToUser(user.userId, 'friend_update', {})
    // Если встречная блокировка осталась, isBlocked внутри сохранит скрытие.
    await refreshPresenceBlocks(user.userId, userId)
    return reply.send({ ok: true })
  })
}

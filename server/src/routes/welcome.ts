import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { requireActiveUser } from '../lib/requireActiveUser'
import { isUserBanned } from '../lib/perms'
import { userCardSelect } from '../lib/userSelect'
import { channelCardSelect } from '../lib/serverSelect'
import { joinUserToServer } from '../lib/realtime'

// Экран первого входа: официальное сообщество платформы и приветственный чат в нём.
//
// Официальность — флаг Server.isOfficial, его ставит глобальный администратор в админке.
// Приветственный чат — ЗАКРЕПЛЁННОЕ обсуждение этого сообщества (при нескольких —
// самое живое), а если закреплённых нет, просто самое живое. Отдельного поля под него
// нет намеренно: «закрепить обсуждение» администратор уже умеет, и один рычаг лучше
// двух, которые могут разойтись.
//
// Официальное сообщество ровно одно — это обеспечивает админский роут (он снимает
// отметку с остальных). findFirst здесь просто страховка на случай ручной правки БД.

const PREVIEW_MEMBERS = 4

export async function welcomeRoutes(app: FastifyInstance) {
  // Явное завершение полноэкранного знакомства. Не выводим его из наличия сообщества
  // или диалога: пользователь мог выполнить один шаг и всё ещё хотеть пройти остальные.
  app.post('/welcome/complete', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const completed = await prisma.user.update({
      where: { id: user.userId },
      data: { welcomeCompletedAt: new Date() },
      select: { welcomeCompletedAt: true }
    })
    return reply.send({ welcomeCompletedAt: completed.welcomeCompletedAt })
  })

  // Карточка официального сообщества для новичка. Возвращает community: null, если
  // администратор ещё ничего не отметил — клиент тогда просто не рисует блок.
  app.get('/welcome', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const server = await prisma.server.findFirst({
      where: { isOfficial: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        description: true,
        avatarUrl: true,
        bannerUrl: true,
        bannerFit: true,
        _count: { select: { memberships: true } },
        memberships: {
          orderBy: { joinedAt: 'asc' },
          take: PREVIEW_MEMBERS,
          select: { user: { select: userCardSelect } }
        },
        discussions: {
          orderBy: [{ pinned: 'desc' }, { updatedAt: 'desc' }],
          take: 1,
          select: { id: true, title: true, updatedAt: true, _count: { select: { posts: true } } }
        }
      }
    })
    if (!server) return reply.send({ community: null })

    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: user.userId, serverId: server.id } },
      select: { id: true }
    })
    const welcome = server.discussions[0] ?? null

    return reply.send({
      community: {
        id: server.id,
        name: server.name,
        description: server.description,
        avatarUrl: server.avatarUrl,
        bannerUrl: server.bannerUrl,
        bannerFit: server.bannerFit,
        memberCount: server._count.memberships,
        members: server.memberships.map((m) => m.user),
        isMember: !!membership,
        welcomeDiscussionId: welcome?.id ?? null,
        welcomeDiscussionTitle: welcome?.title ?? null,
        welcomeDiscussionPosts: welcome?._count.posts ?? 0,
        welcomeDiscussionUpdatedAt: welcome?.updatedAt ?? null
      }
    })
  })

  // Вступление в официальное сообщество без приглашения — тот самый «клик» с экрана
  // первого входа. Открыто только для isOfficial: обычные сообщества по-прежнему
  // закрыты и пускают строго по инвайту.
  app.post('/welcome/join', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const official = await prisma.server.findFirst({
      where: { isOfficial: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true }
    })
    if (!official) return reply.code(404).send({ error: 'Официальное сообщество не настроено' })

    const banCheck = await isUserBanned(user.userId, official.id)
    if (banCheck.banned) return reply.code(403).send({ error: 'Вы забанены в этом сообществе' })

    try {
      await prisma.membership.create({ data: { userId: user.userId, serverId: official.id } })
    } catch (err) {
      // P2002 (@@unique([userId, serverId])) — двойной клик или вторая вкладка.
      // Человек и так уже участник, отвечаем успехом.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err
    }
    joinUserToServer(user.userId, official.id)

    const server = await prisma.server.findUnique({
      where: { id: official.id },
      select: {
        id: true,
        name: true,
        description: true,
        avatarUrl: true,
        bannerUrl: true,
        bannerFit: true,
        rules: true,
        onboardingEnabled: true,
        categories: { orderBy: { position: 'asc' } },
        // Только открытые каналы: только что вступивший новичок правами модератора не обладает.
        channels: { where: { isPrivate: false }, select: channelCardSelect, orderBy: { createdAt: 'asc' } }
      }
    })
    return reply.send({ server })
  })
}

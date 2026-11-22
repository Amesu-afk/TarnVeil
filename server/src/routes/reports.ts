import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { logAdminAction } from '../lib/audit'
import { requireActiveUser } from '../lib/requireActiveUser'

const TARGET_TYPES = new Set(['user', 'message', 'dm', 'discussion', 'post'])

interface Snapshot {
  contentSnapshot: string | null
  authorNameSnapshot: string | null
}

// Копирует содержимое В МОМЕНТ подачи жалобы — чтобы админ видел, что именно репортнули,
// даже если сообщение потом отредактируют/удалят (у Report.targetId нет FK и каскада).
// 'dm' пропускаем: содержимое может быть E2EE на клиенте, сервер не всегда владеет ключом
// расшифровки, да и UI подачи жалобы на dm-сообщение пока не существует.
// 'user' пропускаем: GET /admin/reports и так живым джойном показывает АКТУАЛЬНОЕ имя цели,
// что полезнее замороженного снимка для жалобы на аккаунт.
// Снапшот делается только для контента, который репортёр мог видеть сам: иначе
// жалоба с произвольным id подсовывала бы админам содержимое чужих каналов.
async function canSeeReportedContent(userId: string, serverId: string, admin: boolean): Promise<boolean> {
  if (admin) return true
  const member = await prisma.membership.findUnique({
    where: { userId_serverId: { userId, serverId } },
    select: { userId: true }
  })
  return !!member
}

async function captureSnapshot(targetType: string, targetId: string, userId: string, admin: boolean): Promise<Snapshot> {
  const empty: Snapshot = { contentSnapshot: null, authorNameSnapshot: null }
  try {
    if (targetType === 'post') {
      const post = await prisma.post.findUnique({
        where: { id: targetId },
        select: {
          content: true,
          author: { select: { username: true, displayName: true } },
          discussion: { select: { serverId: true } }
        }
      })
      if (!post) return empty
      if (!(await canSeeReportedContent(userId, post.discussion.serverId, admin))) return empty
      return { contentSnapshot: post.content.slice(0, 2000), authorNameSnapshot: post.author.displayName || post.author.username }
    }
    if (targetType === 'message') {
      const message = await prisma.message.findUnique({
        where: { id: targetId },
        select: {
          content: true,
          author: { select: { username: true, displayName: true } },
          channel: { select: { serverId: true } }
        }
      })
      if (!message) return empty
      if (!(await canSeeReportedContent(userId, message.channel.serverId, admin))) return empty
      return { contentSnapshot: message.content.slice(0, 2000), authorNameSnapshot: message.author.displayName || message.author.username }
    }
    if (targetType === 'discussion') {
      const discussion = await prisma.discussion.findUnique({
        where: { id: targetId },
        select: { title: true, serverId: true, author: { select: { username: true, displayName: true } } }
      })
      if (!discussion) return empty
      if (!(await canSeeReportedContent(userId, discussion.serverId, admin))) return empty
      return { contentSnapshot: discussion.title.slice(0, 2000), authorNameSnapshot: discussion.author.displayName || discussion.author.username }
    }
    return empty
  } catch {
    return empty // сбой снапшота не должен блокировать подачу жалобы
  }
}

export async function reportsRoutes(app: FastifyInstance) {
  // Подать жалобу на пользователя/контент (любой авторизованный). Анти-спам — лимит частоты.
  app.post('/reports', { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const body = (request.body ?? {}) as { targetType?: string; targetId?: string; reason?: string }
    const targetType = (body.targetType ?? '').trim()
    const targetId = (body.targetId ?? '').trim()
    const reason = (body.reason ?? '').trim().slice(0, 500)
    if (!TARGET_TYPES.has(targetType) || !targetId) {
      return reply.code(400).send({ error: 'Некорректная жалоба' })
    }
    const snapshot = await captureSnapshot(targetType, targetId, user.userId, isAdmin(user))
    await prisma.report.create({
      data: { reporterId: user.userId, targetType, targetId, reason, ...snapshot }
    })
    return reply.code(201).send({ ok: true })
  })

  // Список жалоб (только админ). ?all=1 — включая закрытые; по умолчанию только открытые.
  app.get('/admin/reports', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })
    const all = (request.query as { all?: string }).all === '1'
    const reports = await prisma.report.findMany({
      where: all ? {} : { resolved: false },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true,
        targetType: true,
        targetId: true,
        reason: true,
        resolved: true,
        createdAt: true,
        contentSnapshot: true,
        authorNameSnapshot: true,
        reporter: { select: { id: true, username: true, displayName: true } }
      }
    })

    // Обогащаем жалобы на пользователя именем цели (на кого жалоба) — одним батч-запросом.
    const userTargetIds = reports.filter((r) => r.targetType === 'user').map((r) => r.targetId)
    const targets = userTargetIds.length
      ? await prisma.user.findMany({
          where: { id: { in: userTargetIds } },
          select: { id: true, username: true, displayName: true }
        })
      : []
    const tmap = new Map(targets.map((u) => [u.id, u]))

    return reply.send({
      reports: reports.map((r) => ({
        ...r,
        targetUser: r.targetType === 'user' ? tmap.get(r.targetId) ?? null : null
      }))
    })
  })

  // Закрыть жалобу (только админ)
  app.post('/admin/reports/:id/resolve', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })
    const { id } = request.params as { id: string }
    await prisma.report.updateMany({ where: { id }, data: { resolved: true } })
    await logAdminAction(user, 'resolve_report', 'report', id)
    return reply.send({ ok: true })
  })
}

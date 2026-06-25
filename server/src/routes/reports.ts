import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader, isAdmin } from '../lib/auth'
import { logAdminAction } from '../lib/audit'

const TARGET_TYPES = new Set(['user', 'message', 'dm', 'discussion', 'post'])

export async function reportsRoutes(app: FastifyInstance) {
  // Подать жалобу на пользователя/контент (любой авторизованный). Анти-спам — лимит частоты.
  app.post('/reports', { config: { rateLimit: { max: 20, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    const body = (request.body ?? {}) as { targetType?: string; targetId?: string; reason?: string }
    const targetType = (body.targetType ?? '').trim()
    const targetId = (body.targetId ?? '').trim()
    const reason = (body.reason ?? '').trim().slice(0, 500)
    if (!TARGET_TYPES.has(targetType) || !targetId) {
      return reply.code(400).send({ error: 'Некорректная жалоба' })
    }
    await prisma.report.create({
      data: { reporterId: user.userId, targetType, targetId, reason }
    })
    return reply.code(201).send({ ok: true })
  })

  // Список жалоб (только админ). ?all=1 — включая закрытые; по умолчанию только открытые.
  app.get('/admin/reports', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })
    const { id } = request.params as { id: string }
    await prisma.report.updateMany({ where: { id }, data: { resolved: true } })
    await logAdminAction(user, 'resolve_report', 'report', id)
    return reply.send({ ok: true })
  })
}

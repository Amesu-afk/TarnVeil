import type { FastifyInstance } from 'fastify'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { resolveChannelAccess, type ChannelAccessUser } from '../lib/channelAccess'
import { canManageServer } from '../lib/perms'
import { requireActiveUser } from '../lib/requireActiveUser'
import { userCardSelect } from '../lib/userSelect'


interface RsvpRow {
  userId: string
  status: string
}
function summarize(rsvps: RsvpRow[], meId: string, startAt: Date, durationMin: number, now: Date) {
  const endAt = new Date(startAt.getTime() + durationMin * 60000)
  return {
    going: rsvps.filter((r) => r.status === 'going').length,
    myRsvp: rsvps.find((r) => r.userId === meId)?.status ?? null,
    live: now >= startAt && now < endAt,
    endAt,
  }
}

export async function eventsRoutes(app: FastifyInstance) {
  async function canAccess(userId: string, serverId: string, admin: boolean): Promise<boolean> {
    if (admin) return true
    const m = await prisma.membership.findUnique({ where: { userId_serverId: { userId, serverId } } })
    return !!m
  }

  // channelId события отдаём, только если зритель видит сам канал (L5, аудит
  // 2026-11-29): id приватного канала не должен утекать обычному участнику —
  // доступ к каналу и так решает authorizeChannelAccess при переходе, но идентификатор
  // приватной структуры сообщать не нужно. Один SQL на весь список + тот же
  // предикат, что в voice/media (resolveChannelAccess).
  async function visibleChannelIds(
    rows: { channelId: string | null }[],
    user: ChannelAccessUser
  ): Promise<Set<string>> {
    const ids = Array.from(new Set(rows.map((r) => r.channelId).filter((v): v is string => !!v)))
    if (ids.length === 0) return new Set()
    const channelRows = await prisma.$queryRaw<
      { id: string; serverId: string; type: string; isPrivate: boolean; ownerId: string; membershipRole: string | null }[]
    >`
      SELECT c.id, c."serverId", c.type, c."isPrivate", s."ownerId", m.role AS "membershipRole"
        FROM "Channel" c
        INNER JOIN "Server" s ON s.id = c."serverId"
        LEFT JOIN "Membership" m ON m."serverId" = c."serverId" AND m."userId" = ${user.userId}
       WHERE c.id IN (${Prisma.join(ids)})
    `
    const visible = new Set<string>()
    for (const row of channelRows) {
      const access = resolveChannelAccess(user, row, row.membershipRole)
      if (access.ok && (access.canAccessPrivate || !access.isPrivate)) visible.add(row.id)
    }
    return visible
  }

  // Ближайшие события по всем моим сообществам (для «Сегодня» на Главной)
  app.get('/events/upcoming', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const memberships = await prisma.membership.findMany({
      where: { userId: user.userId },
      select: { serverId: true }
    })
    const serverIds = memberships.map((m) => m.serverId)
    const now = new Date()
    const rows = await prisma.event.findMany({
      where: { serverId: { in: serverIds } },
      orderBy: { startAt: 'asc' },
      select: {
        id: true,
        serverId: true,
        channelId: true,
        title: true,
        startAt: true,
        durationMin: true,
        organizer: { select: userCardSelect },
        server: { select: { id: true, name: true } },
        rsvps: { select: { userId: true, status: true } }
      }
    })
    const visibleChannels = await visibleChannelIds(rows, user)
    const events = rows
      .map((e) => {
        const s = summarize(e.rsvps, user.userId, e.startAt, e.durationMin, now)
        return {
          id: e.id,
          serverId: e.serverId,
          serverName: e.server.name,
          channelId: e.channelId && visibleChannels.has(e.channelId) ? e.channelId : null,
          title: e.title,
          startAt: e.startAt,
          durationMin: e.durationMin,
          organizer: e.organizer,
          going: s.going,
          myRsvp: s.myRsvp,
          live: s.live,
          _end: s.endAt
        }
      })
      .filter((e) => e._end >= now)
      .slice(0, 6)
      .map(({ _end, ...e }) => e)
    return reply.send({ events })
  })

  // Список событий сообщества (идущие + предстоящие)
  app.get('/servers/:serverId/events', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canAccess(user.userId, serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    const now = new Date()
    const rows = await prisma.event.findMany({
      where: { serverId },
      orderBy: { startAt: 'asc' },
      select: {
        id: true,
        channelId: true,
        title: true,
        description: true,
        startAt: true,
        durationMin: true,
        organizer: { select: userCardSelect },
        rsvps: { select: { userId: true, status: true } }
      }
    })
    const visibleChannels = await visibleChannelIds(rows, user)
    const events = rows
      .map((e) => {
        const s = summarize(e.rsvps, user.userId, e.startAt, e.durationMin, now)
        return {
          id: e.id,
          channelId: e.channelId && visibleChannels.has(e.channelId) ? e.channelId : null,
          title: e.title,
          description: e.description,
          startAt: e.startAt,
          durationMin: e.durationMin,
          organizer: e.organizer,
          going: s.going,
          myRsvp: s.myRsvp,
          live: s.live,
          _end: s.endAt
        }
      })
      .filter((e) => e._end >= now)
      .map(({ _end, ...e }) => e)
    return reply.send({ events })
  })

  // Создать событие (организатор = я; авто-RSVP «иду»)
  app.post('/servers/:serverId/events', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { serverId } = request.params as { serverId: string }
    if (!(await canAccess(user.userId, serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    const body = request.body as {
      title?: string
      description?: string
      startAt?: string
      durationMin?: number
      channelId?: string | null
    }
    const title = (body.title || '').trim().slice(0, 120)
    if (!title) return reply.code(400).send({ error: 'Нужно название' })
    const startAt = body.startAt ? new Date(body.startAt) : null
    if (!startAt || isNaN(startAt.getTime())) return reply.code(400).send({ error: 'Неверная дата' })
    const durationMin = Math.min(720, Math.max(5, Number(body.durationMin) || 30))

    // Привязанный канал обязан принадлежать ЭТОМУ сообществу (L5): раньше любой
    // id проходил, и событие могло утащить id чужой структуры — и даже вовсе
    // несуществующий, оставляя событие без канала-якоря.
    let channelId: string | null = null
    if (body.channelId) {
      const channel = await prisma.channel.findFirst({
        where: { id: body.channelId, serverId },
        select: { id: true }
      })
      if (!channel) return reply.code(400).send({ error: 'Канал не найден в этом сообществе' })
      channelId = channel.id
    }

    const e = await prisma.event.create({
      data: {
        serverId,
        title,
        description: (body.description || '').trim().slice(0, 500),
        startAt,
        durationMin,
        channelId,
        organizerId: user.userId,
        rsvps: { create: [{ userId: user.userId, status: 'going' }] }
      },
      select: { id: true }
    })
    return reply.send({ id: e.id })
  })

  // Ответ на приглашение: going | declined (upsert)
  app.post('/events/:id/rsvp', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const status = (request.body as { status?: string }).status === 'declined' ? 'declined' : 'going'

    const ev = await prisma.event.findUnique({ where: { id }, select: { serverId: true } })
    if (!ev) return reply.code(404).send({ error: 'Не найдено' })
    if (!(await canAccess(user.userId, ev.serverId, isAdmin(user)))) return reply.code(403).send({ error: 'Нет доступа' })

    await prisma.eventRsvp.upsert({
      where: { eventId_userId: { eventId: id, userId: user.userId } },
      create: { eventId: id, userId: user.userId, status },
      update: { status }
    })
    return reply.send({ status })
  })

  // Удалить событие (организатор, владелец сервера или админ)
  app.delete('/events/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const ev = await prisma.event.findUnique({
      where: { id },
      select: { organizerId: true, serverId: true }
    })
    if (!ev) return reply.code(404).send({ error: 'Не найдено' })
    const can = ev.organizerId === user.userId || (await canManageServer(user, ev.serverId))
    if (!can) return reply.code(403).send({ error: 'Нет прав' })
    await prisma.event.delete({ where: { id } })
    return reply.send({ ok: true })
  })
}

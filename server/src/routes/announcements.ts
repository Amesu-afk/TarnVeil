import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { isAdmin } from '../lib/auth'
import { emitToAll } from '../lib/realtime'
import { requireActiveUser } from '../lib/requireActiveUser'

// Системные объявления «что нового» — публикует админ (обычно при деплое), видят все
// в колокольчике уведомлений. «Прочитано» — курсор User.announcementsSeenAt, синхронизирован
// между устройствами (см. /announcements/seen ниже).
export async function announcementRoutes(app: FastifyInstance) {
  // Последние объявления + мой курсор "просмотрено до" — любой авторизованный (для колокольчика).
  app.get('/announcements', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const [announcements, me] = await Promise.all([
      prisma.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 20 }),
      prisma.user.findUnique({ where: { id: user.userId }, select: { announcementsSeenAt: true } })
    ])
    return reply.send({ announcements, seenAt: me?.announcementsSeenAt ?? null })
  })

  // Отметить все объявления просмотренными "прямо сейчас" (вызывается при открытии колокольчика).
  app.post('/announcements/seen', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return

    const updated = await prisma.user.update({
      where: { id: user.userId },
      data: { announcementsSeenAt: new Date() },
      select: { announcementsSeenAt: true }
    })
    return reply.send({ seenAt: updated.announcementsSeenAt })
  })

  // Опубликовать объявление (только админ) — сразу уходит всем подключённым через сокет.
  app.post('/admin/announcements', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { title, body } = (request.body ?? {}) as { title?: string; body?: string }
    const t = (title ?? '').trim().slice(0, 100)
    const b = (body ?? '').trim().slice(0, 2000)
    if (!t || !b) return reply.code(400).send({ error: 'Укажите заголовок и текст изменений' })

    const announcement = await prisma.announcement.create({
      data: { title: t, body: b, createdBy: user.username }
    })
    emitToAll('announcement_new', announcement)
    return reply.code(201).send({ announcement })
  })

  // Удалить объявление (опечатка и т.п.) — только админ.
  app.delete('/admin/announcements/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { id } = request.params as { id: string }
    await prisma.announcement.delete({ where: { id } }).catch(() => {})
    return reply.send({ ok: true })
  })
}

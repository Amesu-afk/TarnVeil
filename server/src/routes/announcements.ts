import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { getUserFromHeader, isAdmin } from '../lib/auth'
import { emitToAll } from '../lib/realtime'

// Системные объявления «что нового» — публикует админ (обычно при деплое), видят все
// в колокольчике уведомлений. «Прочитано» отслеживается на клиенте (localStorage),
// поэтому здесь только список + публикация + удаление — без состояния на пользователя.
export async function announcementRoutes(app: FastifyInstance) {
  // Последние объявления — любой авторизованный (для колокольчика).
  app.get('/announcements', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })

    const announcements = await prisma.announcement.findMany({ orderBy: { createdAt: 'desc' }, take: 20 })
    return reply.send({ announcements })
  })

  // Опубликовать объявление (только админ) — сразу уходит всем подключённым через сокет.
  app.post('/admin/announcements', async (request, reply) => {
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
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
    const user = getUserFromHeader(request.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'Не авторизован' })
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { id } = request.params as { id: string }
    await prisma.announcement.delete({ where: { id } }).catch(() => {})
    return reply.send({ ok: true })
  })
}

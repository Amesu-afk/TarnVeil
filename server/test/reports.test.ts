import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, promoteToGlobalAdmin, registerUser, type TestUser } from './helpers'

interface ReportItem {
  id: string
  targetType: string
  contentSnapshot: string | null
  authorNameSnapshot: string | null
}

describe('снапшот содержимого жалобы', () => {
  let app: FastifyInstance
  let admin: TestUser
  let author: TestUser
  let reporter: TestUser
  let stranger: TestUser
  let postId: string

  beforeAll(async () => {
    app = await makeApp()
    // База не сбрасывается между запусками, а имя ниже фиксированное — удаляем
    // возможный остаток, чтобы повторный локальный прогон не упал на занятое имя.
    await prisma.user.deleteMany({ where: { username: 'test-admin' } })
    admin = await registerUser(app, { username: 'test-admin' })
    await promoteToGlobalAdmin(admin)
    author = await registerUser(app)
    reporter = await registerUser(app)
    stranger = await registerUser(app)

    // Сервер/обсуждение/пост — напрямую через Prisma, вне охвата HTTP-роутов создания форума
    // (это не тест форума, а тест снапшота жалобы), как и dm.test.ts создаёт DM-сообщение напрямую.
    // Репортёр — участник: снапшот делается только для того, что он мог видеть сам.
    const server = await prisma.server.create({
      data: { name: 'Сервер для жалоб', ownerId: author.id, memberships: { create: [{ userId: reporter.id }] } }
    })
    const discussion = await prisma.discussion.create({
      data: { serverId: server.id, title: 'Обсуждение', authorId: author.id }
    })
    const post = await prisma.post.create({
      data: { discussionId: discussion.id, authorId: author.id, content: 'Спорное сообщение форума' }
    })
    postId = post.id
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('жалоба на пост копирует контент и имя автора', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/reports',
      headers: authHeader(reporter),
      payload: { targetType: 'post', targetId: postId, reason: 'спам' }
    })
    expect(res.statusCode).toBe(201)

    const stored = await prisma.report.findFirst({ where: { targetId: postId } })
    expect(stored?.contentSnapshot).toBe('Спорное сообщение форума')
    expect(stored?.authorNameSnapshot).toBe(author.username)
  })

  it('жалоба на несуществующий id всё равно создаётся, снапшот null', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/reports',
      headers: authHeader(reporter),
      payload: { targetType: 'post', targetId: 'no-such-post-id', reason: 'x' }
    })
    expect(res.statusCode).toBe(201)

    const stored = await prisma.report.findFirst({ where: { targetId: 'no-such-post-id' } })
    expect(stored?.contentSnapshot).toBeNull()
    expect(stored?.authorNameSnapshot).toBeNull()
  })

  it('жалоба на пользователя не снимает снапшот (не нужен — есть живой джойн)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/reports',
      headers: authHeader(reporter),
      payload: { targetType: 'user', targetId: author.id, reason: 'токсичность' }
    })
    expect(res.statusCode).toBe(201)

    const stored = await prisma.report.findFirst({ where: { targetType: 'user', targetId: author.id } })
    expect(stored?.contentSnapshot).toBeNull()
  })

  // Снапшот — путь положить в админ-очередь контент, которого репортёр не видел.
  // Чужой пост из закрытого сообщества копироваться не должен.
  it('жалоба постороннего не копирует контент чужого сообщества', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/reports',
      headers: authHeader(stranger),
      payload: { targetType: 'post', targetId: postId, reason: 'подсовываю контент' }
    })
    expect(res.statusCode).toBe(201)

    const stored = await prisma.report.findFirst({
      where: { reporterId: stranger.id, targetId: postId }
    })
    expect(stored?.contentSnapshot).toBeNull()
    expect(stored?.authorNameSnapshot).toBeNull()
  })

  it('GET /admin/reports отдаёт снапшот администратору', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/reports?all=1', headers: authHeader(admin) })
    expect(res.statusCode).toBe(200)

    const { reports } = res.json() as { reports: ReportItem[] }
    const row = reports.find((r) => r.targetType === 'post' && r.contentSnapshot === 'Спорное сообщение форума')
    expect(row?.authorNameSnapshot).toBe(author.username)
  })

  it('не-администратор получает 403 от /admin/reports', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/reports', headers: authHeader(reporter) })
    expect(res.statusCode).toBe(403)
  })
})

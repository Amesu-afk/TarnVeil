import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import {
  authHeader,
  closeApp,
  makeApp,
  prisma,
  promoteToGlobalAdmin,
  registerUser,
  type TestUser
} from './helpers'

// Экран первого входа. Ровно одно сообщество на платформе помечено официальным, и
// только в него новичок может вступить БЕЗ приглашения — в этом вся особенность
// роутов ниже, и именно её здесь и стерегут: обычные сообщества по-прежнему
// закрыты, а «официальное» не должно превратиться в чёрный ход в любое из них.

describe('экран первого входа', () => {
  let app: FastifyInstance
  let admin: TestUser
  let newcomer: TestUser
  let officialId: string
  let ordinaryId: string
  let restoreOfficial: string[] = []

  beforeAll(async () => {
    app = await makeApp()
    // «Официальное» — одна отметка на всю платформу, поэтому тест не может просто
    // предполагать, что её никто не ставил: на рабочей базе она вполне может быть
    // настоящей. Снимаем на время прогона и возвращаем в afterAll.
    restoreOfficial = (
      await prisma.server.findMany({ where: { isOfficial: true }, select: { id: true } })
    ).map((s) => s.id)
    if (restoreOfficial.length) {
      await prisma.server.updateMany({ where: { isOfficial: true }, data: { isOfficial: false } })
    }
    // Регистраций на файл не больше четырёх: у /auth/register свой счётчик на инстанс.
    admin = await registerUser(app)
    newcomer = await registerUser(app)
    await promoteToGlobalAdmin(admin)

    const official = await prisma.server.create({
      data: { name: `official_${Date.now()}`, description: 'Официальное', ownerId: admin.id }
    })
    officialId = official.id
    const ordinary = await prisma.server.create({
      data: { name: `ordinary_${Date.now()}`, ownerId: admin.id }
    })
    ordinaryId = ordinary.id
    await prisma.membership.create({ data: { userId: admin.id, serverId: officialId, role: 'owner' } })
  })

  afterAll(async () => {
    // Отметка «официальное» — состояние на всю платформу, а не на этот файл: оставить
    // её в базе значит подсунуть следующему прогону сообщество, которого он не заводил.
    // Каскад по serverId уносит членства, обсуждения, каналы и наказания вместе с ними.
    await prisma.server.deleteMany({ where: { id: { in: [officialId, ordinaryId] } } })
    if (restoreOfficial.length) {
      await prisma.server.updateMany({
        where: { id: { in: restoreOfficial } },
        data: { isOfficial: true }
      })
    }
    await closeApp(app)
  })

  const markOfficial = (serverId: string, isOfficial: boolean) =>
    app.inject({
      method: 'POST',
      url: `/admin/servers/${serverId}/official`,
      headers: authHeader(admin),
      payload: { isOfficial }
    })

  const getWelcome = (user: TestUser) =>
    app.inject({ method: 'GET', url: '/welcome', headers: authHeader(user) })

  it('пока ничего не отмечено — сообщества нет, а вступать некуда', async () => {
    const seen = await getWelcome(newcomer)
    expect(seen.statusCode).toBe(200)
    expect(seen.json().community).toBeNull()

    const join = await app.inject({
      method: 'POST',
      url: '/welcome/join',
      headers: authHeader(newcomer)
    })
    expect(join.statusCode).toBe(404)
  })

  it('отметить официальным может только глобальный администратор', async () => {
    const asNewcomer = await app.inject({
      method: 'POST',
      url: `/admin/servers/${officialId}/official`,
      headers: authHeader(newcomer),
      payload: { isOfficial: true }
    })
    expect(asNewcomer.statusCode).toBe(403)

    const asAdmin = await markOfficial(officialId, true)
    expect(asAdmin.statusCode).toBe(200)
    expect(asAdmin.json().isOfficial).toBe(true)
  })

  it('новичок видит карточку сообщества и себя вне его', async () => {
    const seen = await getWelcome(newcomer)
    const community = seen.json().community
    expect(community.id).toBe(officialId)
    expect(community.description).toBe('Официальное')
    expect(community.isMember).toBe(false)
    expect(community.memberCount).toBe(1)
  })

  it('приветственный чат — ЗАКРЕПЛЁННОЕ обсуждение, даже если оно не самое свежее', async () => {
    const pinned = await prisma.discussion.create({
      data: { serverId: officialId, title: 'С чего начать', authorId: admin.id, pinned: true }
    })
    // Незакреплённое и заведомо более свежее: сортировка по активности одна его и
    // выбрала бы, а закрепление администратора должно её перебивать.
    await prisma.discussion.create({
      data: { serverId: officialId, title: 'Болталка', authorId: admin.id, pinned: false }
    })

    const community = (await getWelcome(newcomer)).json().community
    expect(community.welcomeDiscussionId).toBe(pinned.id)
    expect(community.welcomeDiscussionTitle).toBe('С чего начать')
  })

  it('вступление без приглашения работает и повторяется без ошибки', async () => {
    const first = await app.inject({ method: 'POST', url: '/welcome/join', headers: authHeader(newcomer) })
    expect(first.statusCode).toBe(200)
    expect(first.json().server.id).toBe(officialId)

    // Двойной клик или вторая вкладка: человек уже участник, это успех, а не конфликт.
    const second = await app.inject({ method: 'POST', url: '/welcome/join', headers: authHeader(newcomer) })
    expect(second.statusCode).toBe(200)

    const memberships = await prisma.membership.count({
      where: { userId: newcomer.id, serverId: officialId }
    })
    expect(memberships).toBe(1)

    const community = (await getWelcome(newcomer)).json().community
    expect(community.isMember).toBe(true)
    expect(community.memberCount).toBe(2)
  })

  it('вступление отдаёт только открытые каналы', async () => {
    const open = await prisma.channel.create({
      data: { serverId: officialId, name: 'общий', type: 'text', isPrivate: false }
    })
    await prisma.channel.create({
      data: { serverId: officialId, name: 'модераторы', type: 'text', isPrivate: true }
    })

    const joined = await app.inject({ method: 'POST', url: '/welcome/join', headers: authHeader(newcomer) })
    const names = (joined.json().server.channels as { id: string; name: string }[]).map((c) => c.name)
    expect(names).toContain('общий')
    expect(names).not.toContain('модераторы')
    expect(names).toHaveLength(1)
    expect(joined.json().server.channels[0].id).toBe(open.id)
  })

  it('забаненного в сообществе не пускает', async () => {
    const banned = await registerUser(app)
    await prisma.punishment.create({
      data: { serverId: officialId, userId: banned.id, moderatorId: admin.id, type: 'ban' }
    })

    const join = await app.inject({ method: 'POST', url: '/welcome/join', headers: authHeader(banned) })
    expect(join.statusCode).toBe(403)
    expect(
      await prisma.membership.count({ where: { userId: banned.id, serverId: officialId } })
    ).toBe(0)
  })

  it('официальное сообщество ровно одно: отметка снимается с прежнего', async () => {
    expect((await markOfficial(ordinaryId, true)).statusCode).toBe(200)

    const marked = await prisma.server.findMany({ where: { isOfficial: true }, select: { id: true } })
    expect(marked).toHaveLength(1)
    expect(marked[0].id).toBe(ordinaryId)

    // И новичка теперь ведут в новое, а не в старое.
    expect((await getWelcome(newcomer)).json().community.id).toBe(ordinaryId)
  })

  it('завершение знакомства проставляет отметку и не зависит от вступления', async () => {
    const before = await prisma.user.findUnique({
      where: { id: newcomer.id },
      select: { welcomeCompletedAt: true }
    })
    // Пользователь УЖЕ вступил в сообщество выше, а экран всё ещё считается непройденным:
    // шаги знакомства закрывает только явное завершение.
    expect(before?.welcomeCompletedAt).toBeNull()

    const done = await app.inject({
      method: 'POST',
      url: '/welcome/complete',
      headers: authHeader(newcomer)
    })
    expect(done.statusCode).toBe(200)
    expect(done.json().welcomeCompletedAt).toBeTruthy()

    const after = await prisma.user.findUnique({
      where: { id: newcomer.id },
      select: { welcomeCompletedAt: true }
    })
    expect(after?.welcomeCompletedAt).not.toBeNull()
  })

  it('без токена не отдаёт ничего', async () => {
    expect((await app.inject({ method: 'GET', url: '/welcome' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/welcome/join' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/welcome/complete' })).statusCode).toBe(401)
  })
})

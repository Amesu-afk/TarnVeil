import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

interface GlobalUser {
  id: string
  username: string
  displayName: string | null
  avatarUrl: string | null
}
interface GlobalServer {
  id: string
  name: string
  description: string | null
  avatarUrl: string | null
  memberCount: number
}

// Глобальный поиск (GET /search/global) и вступление в открытое сообщество
// в один клик (POST /servers/:id/join). Открытость — Server.isDiscoverable.
describe('глобальный поиск и открытое сообщество', () => {
  let app: FastifyInstance
  let owner: TestUser // владелец открытого и закрытого сообществ
  let stranger: TestUser // посторонний: никого не знает, ни в чьих сообществах не состоит
  let banned: TestUser // забанен в открытом сообществе ДО попытки вступить
  let openServerId: string
  let closedServerId: string

  beforeAll(async () => {
    app = await makeApp()
    // test.db не сбрасывается между прогонами — фиксированные логины чистим заранее.
    // Сначала серверы этих пользователей (FK Server.ownerId без каскада), потом самих.
    const stale = await prisma.user.findMany({ where: { username: { in: ['gq-owner', 'gq-stranger', 'gq-banned', 'gq-guest'] } }, select: { id: true } })
    await prisma.server.deleteMany({ where: { ownerId: { in: stale.map((u) => u.id) } } })
    await prisma.user.deleteMany({ where: { username: { in: ['gq-owner', 'gq-stranger', 'gq-banned', 'gq-guest'] } } })
    owner = await registerUser(app, { username: 'gq-owner' })
    stranger = await registerUser(app, { username: 'gq-stranger' })
    banned = await registerUser(app, { username: 'gq-banned' })
    // Гостевой аккаунт — в глобальном поиске людей его быть не должно
    await prisma.user.create({
      data: { username: 'gq-guest', usernameLower: 'gq-guest', passwordHash: 'not-a-real-hash', isGuest: true }
    })

    const open = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Открытый Квиз-клуб' }
    })
    openServerId = (open.json() as { server: { id: string } }).server.id
    await prisma.server.update({
      where: { id: openServerId },
      data: { description: 'Квизы каждый вечер', isDiscoverable: true }
    })

    const closed = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Закрытый салон Квиз' }
    })
    closedServerId = (closed.json() as { server: { id: string } }).server.id
    expect((await prisma.server.findUniqueOrThrow({ where: { id: closedServerId } })).isDiscoverable).toBe(false)

    // Своё сообщество чужака: он там уже участник — в СВОЁМ глобальном поиске его быть не должно
    const mine = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(stranger),
      payload: { name: 'Мой личный Квиз' }
    })
    void mine
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('без токена — 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/search/global?q=квиз' })
    expect(res.statusCode).toBe(401)
  })

  it('короткий запрос (менее 2 символов) — пустая выдача', async () => {
    const res = await app.inject({ method: 'GET', url: '/search/global?q=%D0%BA', headers: authHeader(stranger) })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ users: [], servers: [] })
  })

  it('находит людей по логину (регистр не важен), исключает себя и гостей', async () => {
    const res = await app.inject({ method: 'GET', url: '/search/global?q=GQ-', headers: authHeader(stranger) })
    const body = res.json() as { users: GlobalUser[] }
    const names = body.users.map((u) => u.username)
    expect(names).toContain('gq-owner')
    expect(names).toContain('gq-banned')
    // Сам просящий и гостевой аккаунт не выдаются
    expect(names).not.toContain('gq-stranger')
    expect(names).not.toContain('gq-guest')
    // В выдаче ровно поля карточки профиля, без хэшей и прочего
    const ownerHit = body.users.find((u) => u.username === 'gq-owner')
    expect(ownerHit).toMatchObject({ username: 'gq-owner', displayName: null })
    expect(ownerHit && Object.keys(ownerHit).sort()).toEqual(['avatarUrl', 'displayName', 'id', 'username'])
  })

  it('находит открытые сообщества по названию и описанию; закрытые и свои не выдаёт', async () => {
    const byName = await app.inject({ method: 'GET', url: '/search/global?q=%D0%BA%D0%B2%D0%B8%D0%B7', headers: authHeader(stranger) })
    const body = byName.json() as { servers: GlobalServer[] }
    const ids = body.servers.map((s) => s.id)
    expect(ids).toContain(openServerId)
    expect(ids).not.toContain(closedServerId) // закрытое не светится
    // «Мой личный Квиз» чужака пропущен: свои сообщества в глобальном поиске не нужны
    const mineId = (await prisma.server.findFirst({ where: { name: 'Мой личный Квиз' } }))?.id
    expect(mineId).toBeTruthy()
    expect(ids).not.toContain(mineId)

    // Поиск по описанию, регистр не важен
    const byDesc = await app.inject({ method: 'GET', url: '/search/global?q=%D0%92%D0%95%D0%A7%D0%95%D0%A0', headers: authHeader(stranger) })
    const descIds = ((byDesc.json() as { servers: GlobalServer[] }).servers).map((s) => s.id)
    expect(descIds).toContain(openServerId)

    // Счётчик участников, чтобы карточка поиска могла его показать
    const hit = body.servers.find((s) => s.id === openServerId)
    expect(hit?.memberCount).toBe(1)
  })

  it('вступает в открытое сообщество в один клик, повтор безвреден', async () => {
    const first = await app.inject({ method: 'POST', url: `/servers/${openServerId}/join`, headers: authHeader(stranger) })
    expect(first.statusCode).toBe(200)
    const server = (first.json() as { server: { id: string; name: string } }).server
    expect(server.id).toBe(openServerId)
    expect(server.name).toBe('Открытый Квиз-клуб')

    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: stranger.id, serverId: openServerId } }
    })
    expect(membership).not.toBeNull()

    // Повторный клик — идемпотентный успех, без дублей membership
    const again = await app.inject({ method: 'POST', url: `/servers/${openServerId}/join`, headers: authHeader(stranger) })
    expect(again.statusCode).toBe(200)
    const memberships = await prisma.membership.findMany({ where: { userId: stranger.id, serverId: openServerId } })
    expect(memberships).toHaveLength(1)

    // Сообщество теперь «своё» — клиент увидит его в GET /servers
    const list = await app.inject({ method: 'GET', url: '/servers', headers: authHeader(stranger) })
    const mine = ((list.json() as { servers: Array<{ id: string }> }).servers).map((s) => s.id)
    expect(mine).toContain(openServerId)
  })

  it('в закрытое сообщество без кода не пускает', async () => {
    const res = await app.inject({ method: 'POST', url: `/servers/${closedServerId}/join`, headers: authHeader(stranger) })
    expect(res.statusCode).toBe(403)
    expect((res.json() as { error: string }).error).toContain('закрытое')
    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: stranger.id, serverId: closedServerId } }
    })
    expect(membership).toBeNull()
  })

  it('забаненному вступление недоступно, даже если сообщество открытое', async () => {
    await prisma.punishment.create({
      data: { serverId: openServerId, userId: banned.id, moderatorId: owner.id, type: 'ban', reason: 'тест' }
    })
    const res = await app.inject({ method: 'POST', url: `/servers/${openServerId}/join`, headers: authHeader(banned) })
    expect(res.statusCode).toBe(403)
    expect((res.json() as { error: string }).error).toContain('забанены')
    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: banned.id, serverId: openServerId } }
    })
    expect(membership).toBeNull()
  })

  it('владелец закрывает сообщество (isDiscoverable=false), и оно исчезает из глобального поиска', async () => {
    // Обычный участник не может менять открытость
    const forbidden = await app.inject({
      method: 'PATCH',
      url: `/servers/${openServerId}`,
      headers: authHeader(stranger),
      payload: { isDiscoverable: false }
    })
    expect(forbidden.statusCode).toBe(403)

    // Владелец закрывает; banned (не участник) больше его в поиске не видит
    const close = await app.inject({
      method: 'PATCH',
      url: `/servers/${openServerId}`,
      headers: authHeader(owner),
      payload: { isDiscoverable: false }
    })
    expect(close.statusCode).toBe(200)
    expect((close.json() as { server: { isDiscoverable: boolean } }).server.isDiscoverable).toBe(false)

    const search = await app.inject({ method: 'GET', url: '/search/global?q=%D0%BA%D0%B2%D0%B8%D0%B7', headers: authHeader(banned) })
    const ids = ((search.json() as { servers: GlobalServer[] }).servers).map((s) => s.id)
    expect(ids).not.toContain(openServerId)

    // И вступление в один клик больше не работает — только по коду
    const join = await app.inject({ method: 'POST', url: `/servers/${openServerId}/join`, headers: authHeader(banned) })
    expect(join.statusCode).toBe(403)
  })
})

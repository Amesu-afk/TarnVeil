import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Тесты в этом файле идут ПОСЛЕДОВАТЕЛЬНО и намеренно делят состояние (роль "outsider"
// меняется по ходу файла: чужой → обычный участник) — так удаётся уложиться в лимит
// /auth/register (5 регистраций/5мин на файл, свежий счётчик на каждый buildApp()),
// не создавая пользователя под каждую проверку с нуля.
describe('права доступа в сообществе (участник/модератор/админ/владелец)', () => {
  let app: FastifyInstance
  let owner: TestUser
  let admin: TestUser // промотан из member → admin
  let moderator: TestUser // промотан из member → moderator
  let outsider: TestUser // сперва вообще не участник, потом обычный member
  let serverId: string
  let inviteCode: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    admin = await registerUser(app)
    moderator = await registerUser(app)
    outsider = await registerUser(app)

    const createRes = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Тестовое сообщество' }
    })
    serverId = (createRes.json() as { server: { id: string } }).server.id

    const inviteRes = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: {}
    })
    inviteCode = (inviteRes.json() as { code: string }).code

    await app.inject({ method: 'POST', url: `/invites/${inviteCode}/join`, headers: authHeader(admin) })
    await app.inject({ method: 'POST', url: `/invites/${inviteCode}/join`, headers: authHeader(moderator) })

    await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${admin.id}/role`,
      headers: authHeader(owner),
      payload: { role: 'admin' }
    })
    await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${moderator.id}/role`,
      headers: authHeader(owner),
      payload: { role: 'moderator' }
    })
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('человек, не состоящий в сообществе, не может создать в нём канал', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/channels`,
      headers: authHeader(outsider),
      payload: { name: 'left-field-channel', type: 'text' }
    })
    expect(res.statusCode).toBe(403)
  })

  it('после вступления обычный участник всё ещё не может переименовать сообщество (нужен admin/owner)', async () => {
    await app.inject({ method: 'POST', url: `/invites/${inviteCode}/join`, headers: authHeader(outsider) })

    const res = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverId}`,
      headers: authHeader(outsider),
      payload: { name: 'Попытка обычного участника' }
    })
    expect(res.statusCode).toBe(403)
  })

  it('admin может переименовать сообщество', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverId}`,
      headers: authHeader(admin),
      payload: { name: 'Переименовано админом' }
    })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { server: { name: string } }).server.name).toBe('Переименовано админом')
  })

  it('moderator видит список банов (mod+), но не может переименовать сообщество (только admin+)', async () => {
    const bansRes = await app.inject({
      method: 'GET',
      url: `/servers/${serverId}/bans`,
      headers: authHeader(moderator)
    })
    expect(bansRes.statusCode).toBe(200)

    const renameRes = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverId}`,
      headers: authHeader(moderator),
      payload: { name: 'Попытка модератора' }
    })
    expect(renameRes.statusCode).toBe(403)
  })

  it('moderator не может назначать роли — это привилегия owner/admin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${outsider.id}/role`,
      headers: authHeader(moderator),
      payload: { role: 'admin' }
    })
    expect(res.statusCode).toBe(403)
  })

  // Владелец уходит: владение переходит старшему по роли (admin), а не случайному
  // участнику, который оказался первым в списке.
  it('выход владельца передаёт владение админу, а не первому участнику', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: `/servers/${serverId}/members/${owner.id}`,
      headers: authHeader(owner)
    })
    expect(res.statusCode).toBe(200)
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { ownerId: true } })
    expect(server?.ownerId).toBe(admin.id)
  })
})

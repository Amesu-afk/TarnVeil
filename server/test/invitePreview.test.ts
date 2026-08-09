import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// «Что это за приглашение» — без вступления. Карточка приглашения в переписке показывает
// это ДО согласия: раньше в чат приходила голая ссылка, и человек узнавал, куда его позвали,
// только уже вступив.

describe('предпросмотр приглашения', () => {
  let app: FastifyInstance
  let owner: TestUser
  let guest: TestUser
  let serverId: string
  let code: string

  const preview = (user: TestUser, inviteCode = code) =>
    app.inject({ method: 'GET', url: `/invites/${inviteCode}`, headers: authHeader(user) })

  const makeInvite = async (body: Record<string, unknown> = {}) => {
    const res = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/invites`,
      headers: authHeader(owner),
      payload: body,
    })
    return res.json().code as string
  }

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    guest = await registerUser(app)

    const created = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Клуб проверки' },
    })
    serverId = created.json().id ?? created.json().server?.id
    code = await makeInvite()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('показывает, куда зовут', async () => {
    const res = await preview(guest)
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.server.name).toBe('Клуб проверки')
    expect(body.server.members).toBe(1)
    expect(body.state).toBe('ok')
    expect(body.alreadyMember).toBe(false)
  })

  it('предпросмотр НЕ вступает в сообщество', async () => {
    await preview(guest)
    const member = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: guest.id, serverId } },
    })
    expect(member).toBeNull()
    // И не расходует одноразовость приглашения
    const invite = await prisma.invite.findUnique({ where: { code } })
    expect(invite?.uses).toBe(0)
  })

  it('участнику предлагают не вступить, а открыть', async () => {
    const res = await preview(owner)
    expect(res.json().alreadyMember).toBe(true)
  })

  it('истёкшее приглашение видно как истёкшее, а не как рабочее', async () => {
    const expiring = await makeInvite({ expiresIn: 60 })
    await prisma.invite.update({
      where: { code: expiring },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    expect((await preview(guest, expiring)).json().state).toBe('expired')
  })

  it('исчерпанное приглашение — тоже отдельное состояние', async () => {
    const limited = await makeInvite({ maxUses: 1 })
    await prisma.invite.update({ where: { code: limited }, data: { uses: 1 } })
    expect((await preview(guest, limited)).json().state).toBe('exhausted')
  })

  it('несуществующий код — 404, а не пустая карточка', async () => {
    expect((await preview(guest, 'нет-такого')).statusCode).toBe(404)
  })

  it('без входа приглашение не подсмотреть', async () => {
    const res = await app.inject({ method: 'GET', url: `/invites/${code}` })
    expect(res.statusCode).toBe(401)
  })
})

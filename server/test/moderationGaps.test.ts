import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Регрессии независимого аудита 2026-11-29 (release/4.0.6):
//  • H1 — забаненного нельзя вернуть прямым добавлением в участники;
//  • H2 — инвайты отзываемы (DELETE) и гасятся при бане/кике/выходе создателя;
//  • M1 — мут сообщества закрывает голос: вход отклоняется, а уже сидящий
//    выселяется с причиной 'muted'.
// Пользователей три (лимит /auth/register на файл — 4), файлы идут последовательно.

describe('модерационные дыры: ре-добан, отзыв инвайтов, мут в голосу', () => {
  let app: FastifyInstance
  let url: string
  let owner: TestUser
  let member: TestUser
  let serverId: string
  let voiceChannelId: string
  const open: Socket[] = []

  const connect = (user: TestUser): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, { auth: { token: user.token }, transports: ['websocket'], reconnection: false, timeout: 5000 })
      open.push(socket)
      socket.on('connect', () => resolve(socket))
      socket.on('connect_error', reject)
    })

  const voiceJoin = (socket: Socket, channelId: string): Promise<{ ok: true } | { ok: false; error: string }> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit('voice_join', channelId, (result: { ok: true } | { ok: false; error: string }) => {
        clearTimeout(timer)
        resolve(result)
      })
    })

  const nextEvent = <T>(socket: Socket, event: string): Promise<T> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(event, onEvent)
        reject(new Error(`не пришло событие ${event}`))
      }, 4000)
      const onEvent = (payload: T) => {
        clearTimeout(timer)
        resolve(payload)
      }
      socket.once(event, onEvent)
    })

  const createInvite = async (as: TestUser): Promise<string> => {
    const res = await app.inject({ method: 'POST', url: `/servers/${serverId}/invites`, headers: authHeader(as), payload: {} })
    expect(res.statusCode).toBe(201)
    return (res.json() as { code: string }).code
  }

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    owner = await registerUser(app)
    member = await registerUser(app)

    const created = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Аудит модерация' }
    })
    serverId = (created.json() as { server: { id: string } }).server.id

    const channel = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/channels`,
      headers: authHeader(owner),
      payload: { name: 'Голос', type: 'voice' }
    })
    expect(channel.statusCode).toBe(201)
    voiceChannelId = (channel.json() as { channel: { id: string } }).channel.id

    const code = await createInvite(owner)
    const join = await app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(member) })
    expect(join.statusCode).toBe(200)
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('H1: прямое добавление не обходит активный бан; после разбана — можно', async () => {
    const ban = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${member.id}/ban`,
      headers: authHeader(owner),
      payload: { reason: 'spam' }
    })
    expect(ban.statusCode).toBe(200)

    const reAdd = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members`,
      headers: authHeader(owner),
      payload: { memberIds: [member.id] }
    })
    expect(reAdd.statusCode).toBe(409)
    expect((reAdd.json() as { code?: string }).code).toBe('member_banned')
    const membership = await prisma.membership.findUnique({
      where: { userId_serverId: { userId: member.id, serverId } }
    })
    expect(membership).toBeNull()

    // Форум забаненному по-прежнему недоступен.
    const forum = await app.inject({
      method: 'GET',
      url: `/servers/${serverId}/discussions`,
      headers: authHeader(member)
    })
    expect(forum.statusCode).toBe(403)
  })

  it('H2: бан создателя гасит его инвайты, а разбаненного можно добавить обратно', async () => {
    // По ходу H1 member забанен. Его инвайт, созданный до бана, мёртв; создаём
    // состояние проверяем на актуальной строке: сначала разбан.
    const unban = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${member.id}/unban`,
      headers: authHeader(owner),
      payload: {}
    })
    expect(unban.statusCode).toBe(200)

    const add = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members`,
      headers: authHeader(owner),
      payload: { memberIds: [member.id] }
    })
    expect(add.statusCode).toBe(200)

    // Инвайт от имени участника — и повторный бан: код должен умереть вместе с членством.
    const hisCode = await createInvite(member)
    const ban2 = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${member.id}/ban`,
      headers: authHeader(owner),
      payload: { reason: 'again' }
    })
    expect(ban2.statusCode).toBe(200)

    const preview = await app.inject({ method: 'GET', url: `/invites/${hisCode}`, headers: authHeader(owner) })
    expect(preview.statusCode).toBe(404)
  })

  it('H2: список инвайтов и явный отзыв (только управляющий)', async () => {
    // Возвращаем участника для дальнейших проверок.
    await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${member.id}/unban`,
      headers: authHeader(owner),
      payload: {}
    })
    const add = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members`,
      headers: authHeader(owner),
      payload: { memberIds: [member.id] }
    })
    expect(add.statusCode).toBe(200)

    const code = await createInvite(owner)

    const list = await app.inject({ method: 'GET', url: `/servers/${serverId}/invites`, headers: authHeader(owner) })
    expect(list.statusCode).toBe(200)
    const codes = (list.json() as { invites: { code: string }[] }).invites.map((i) => i.code)
    expect(codes).toContain(code)

    // Обычный участник отозвать чужой инвайт не может.
    const denied = await app.inject({
      method: 'DELETE',
      url: `/servers/${serverId}/invites/${code}`,
      headers: authHeader(member)
    })
    expect(denied.statusCode).toBe(403)

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/servers/${serverId}/invites/${code}`,
      headers: authHeader(owner)
    })
    expect(revoked.statusCode).toBe(200)

    const join = await app.inject({ method: 'POST', url: `/invites/${code}/join`, headers: authHeader(member) })
    expect(join.statusCode).toBe(404)
  })

  it('M1: мут запрещает вход в голос и выгоняет уже сидящего; после размута — снова можно', async () => {
    const socket = await connect(member)

    const joined = await voiceJoin(socket, voiceChannelId)
    expect(joined).toEqual({ ok: true })

    const forced = nextEvent<{ channelId: string; reason?: string }>(socket, 'voice_force_leave')
    const mute = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${member.id}/mute`,
      headers: authHeader(owner),
      payload: { reason: 'шумит', duration: 10 }
    })
    expect(mute.statusCode).toBe(200)
    expect(await forced).toMatchObject({ channelId: voiceChannelId, reason: 'muted' })

    const rejoin = await voiceJoin(socket, voiceChannelId)
    expect(rejoin.ok).toBe(false)
    if (!rejoin.ok) expect(rejoin.error).toContain('заглуш')

    // Media-токен замученному тоже не выдаётся (даже сохранись presence).
    const media = await app.inject({
      method: 'GET',
      url: `/media/session?room=${encodeURIComponent(voiceChannelId)}`,
      headers: authHeader(member)
    })
    expect(media.statusCode).toBe(403)

    const unmute = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members/${member.id}/unmute`,
      headers: authHeader(owner),
      payload: {}
    })
    expect(unmute.statusCode).toBe(200)

    // Снятие мута должно позволять повторный вход в ту же комнату тем же сокетом.
    const rejoinAfter = await voiceJoin(socket, voiceChannelId)
    expect(rejoinAfter).toEqual({ ok: true })
  })

  it('H2: выход участника гасит его инвайты', async () => {
    const code = await createInvite(member)
    const leave = await app.inject({
      method: 'DELETE',
      url: `/servers/${serverId}/members/${member.id}`,
      headers: authHeader(member),
      payload: {}
    })
    expect(leave.statusCode).toBe(200)
    const preview = await app.inject({ method: 'GET', url: `/invites/${code}`, headers: authHeader(owner) })
    expect(preview.statusCode).toBe(404)
  })
})

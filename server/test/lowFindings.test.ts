import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import jwt from 'jsonwebtoken'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'
import { verifyToken } from '../src/lib/auth'
import { recordMissedCall } from '../src/lib/missedCall'

// Регрессии Low-уровня независимого аудита 2026-11-29:
//  L5 — channelId события: чужой сервер отклоняется, id приватного канала
//       не утекает обычному участнику;
//  L6 — ACL-кэш /uploads: грант, производный от членства, живёт секунды,
//       а не минуту — после кика старый участник теряет файлы быстро;
//  L7 — потолки исходящих заявок в друзья;
//  L8 — «пропущенный звонок» не создаёт диалог не-друзьям;
//  L9 — verifyToken принимает только HS256.

function buildMultipartFile(filename: string, data: Buffer): { body: Buffer; contentType: string } {
  const boundary = '----vitest-boundary-' + Math.random().toString(16).slice(2)
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  return { body: Buffer.concat([head, data, tail]), contentType: `multipart/form-data; boundary=${boundary}` }
}

describe('Low-уровневые исправления аудита', () => {
  let app: FastifyInstance
  let owner: TestUser
  let member: TestUser
  let stranger: TestUser
  let serverId: string

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    member = await registerUser(app)
    stranger = await registerUser(app)

    const created = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Low findings' }
    })
    serverId = (created.json() as { server: { id: string } }).server.id

    await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/members`,
      headers: authHeader(owner),
      payload: { memberIds: [member.id] }
    })
  })

  afterAll(async () => {
    await closeApp(app)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('L9: verifyToken принимает только подписи HS256', () => {
    const secret = process.env.JWT_SECRET ?? 'dev-secret-please-change-me'
    const payload = { userId: 'u', username: 'x', sessionVersion: 1, sid: 's' }
    const hs256 = jwt.sign(payload, secret, { algorithm: 'HS256', expiresIn: '5m' })
    expect(verifyToken(hs256)?.userId).toBe('u')
    const hs512 = jwt.sign(payload, secret, { algorithm: 'HS512', expiresIn: '5m' })
    // Раньше принимался: jsonwebtoken без пина алгоритмов любил любую HMAC-подпись
    // тем же секретом.
    expect(verifyToken(hs512)).toBeNull()
  })

  it('L8: пропущенный звонок не создаёт диалог не-друзьям', async () => {
    // Прямой вызов: групповой звонок зовёт recordMissedCall и для не-друзей.
    await recordMissedCall(owner.id, stranger.id)
    expect(
      await prisma.directMessage.findMany({
        where: { senderId: owner.id, recipientId: stranger.id, kind: 'missed_call' }
      })
    ).toHaveLength(0)

    await prisma.friendship.create({
      data: { requesterId: owner.id, addresseeId: stranger.id, status: 'accepted' }
    })
    await recordMissedCall(owner.id, stranger.id)
    expect(
      await prisma.directMessage.findMany({
        where: { senderId: owner.id, recipientId: stranger.id, kind: 'missed_call' }
      })
    ).toHaveLength(1)
    // Убираем след, чтобы не мешал L6 (тот же аккаунт).
    await prisma.directMessage.deleteMany({ where: { kind: 'missed_call' } })
  })

  it('L5: событие не привязывается к каналу чужого сообщества', async () => {
    const other = await app.inject({
      method: 'POST',
      url: '/servers',
      headers: authHeader(owner),
      payload: { name: 'Чужое' }
    })
    const otherServerId = (other.json() as { server: { id: string } }).server.id
    const foreignChannel = await app.inject({
      method: 'POST',
      url: `/servers/${otherServerId}/channels`,
      headers: authHeader(owner),
      payload: { name: 'чужой', type: 'text' }
    })
    const foreignId = (foreignChannel.json() as { channel: { id: string } }).channel.id

    const res = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/events`,
      headers: authHeader(owner),
      payload: { title: 'встреча', startAt: new Date(Date.now() + 86400000).toISOString(), channelId: foreignId }
    })
    expect(res.statusCode).toBe(400)
  })

  it('L5: id приватного канала события скрыт от обычного участника', async () => {
    const priv = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/channels`,
      headers: authHeader(owner),
      payload: { name: 'staff-only', type: 'voice', isPrivate: true }
    })
    const privId = (priv.json() as { channel: { id: string } }).channel.id

    const created = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/events`,
      headers: authHeader(owner),
      payload: { title: 'закрытая', startAt: new Date(Date.now() + 86400000).toISOString(), channelId: privId }
    })
    expect(created.statusCode).toBe(200)

    const asOwner = await app.inject({ method: 'GET', url: `/servers/${serverId}/events`, headers: authHeader(owner) })
    const ownerRow = (asOwner.json() as { events: { channelId: string | null }[] }).events.find(
      (e) => e.channelId === privId
    )
    expect(ownerRow).toBeTruthy() // владелец видит и канал, и его id

    const asMember = await app.inject({ method: 'GET', url: `/servers/${serverId}/events`, headers: authHeader(member) })
    const memberEvents = (asMember.json() as { events: { title: string; channelId: string | null }[] }).events
    const memberRow = memberEvents.find((e) => e.title === 'закрытая')
    expect(memberRow).toBeTruthy()
    expect(memberRow?.channelId).toBeNull() // id приватного канала не утекает
  })

  it('L7: общий потолок исходящих заявок и отсутствие дублей на пару', async () => {
    // Тестовая БД персистентна между прогонами: подчищаем остаток прошлой попытки.
    await prisma.friendship.deleteMany({ where: { requesterId: member.id, status: 'pending' } })
    const prevCap = process.env.MAX_PENDING_FRIEND_REQUESTS
    process.env.MAX_PENDING_FRIEND_REQUESTS = '2'
    try {
      const send = (username: string) =>
        app.inject({
          method: 'POST',
          url: '/friends/requests',
          headers: authHeader(member),
          payload: { username }
        })

      expect((await send(stranger.username)).statusCode).toBe(201)
      expect((await send(owner.username)).statusCode).toBe(201)
      // Потолок: третья висящая заявка отклоняется ДО создания строки.
      expect((await send(stranger.username)).statusCode).toBe(429)
      expect(
        await prisma.friendship.count({ where: { requesterId: member.id, status: 'pending' } })
      ).toBe(2)

      // Структурный инвариант ниже потолка: на пару ровно одна заявка,
      // повтор — 400, а не новая строка.
      process.env.MAX_PENDING_FRIEND_REQUESTS = prevCap
      const dup = await send(stranger.username)
      expect(dup.statusCode).toBe(400)
      expect(
        await prisma.friendship.count({ where: { requesterId: member.id, status: 'pending' } })
      ).toBe(2)
    } finally {
      if (prevCap === undefined) delete process.env.MAX_PENDING_FRIEND_REQUESTS
      else process.env.MAX_PENDING_FRIEND_REQUESTS = prevCap
      await prisma.friendship.deleteMany({ where: { requesterId: member.id, status: 'pending' } })
    }
  })

  it('L6: после кика файлы сообщества отдаются не дольше ~10 секунд', async () => {
    // Грант «участник сообщества видит вложение канала» кэшируется; после кика
    // membership исчезает мгновенно, а старый код держал allow минуту.
    const channel = await app.inject({
      method: 'POST',
      url: `/servers/${serverId}/channels`,
      headers: authHeader(owner),
      payload: { name: 'general', type: 'text' }
    })
    const channelId = (channel.json() as { channel: { id: string } }).channel.id

    const { body, contentType } = buildMultipartFile('attach.bin', Buffer.alloc(256, 9))
    const up = await app.inject({
      method: 'POST',
      url: '/upload',
      headers: { ...authHeader(member), 'content-type': contentType },
      payload: body
    })
    expect(up.statusCode).toBe(200)
    const cleanUrl = (up.json() as { url: string }).url.split('?')[0]

    await prisma.message.create({
      data: { channelId, authorId: owner.id, content: 'с файлом', attachmentUrl: cleanUrl }
    })

    const mediaRes = await app.inject({ method: 'GET', url: '/auth/media-token', headers: authHeader(member) })
    const mediaToken = (mediaRes.json() as { mediaToken: string }).mediaToken
    const fileGet = () =>
      app.inject({ method: 'GET', url: `${cleanUrl}?t=${encodeURIComponent(mediaToken)}` })

    expect((await fileGet()).statusCode).toBe(200) // положительный грант закэширован

    const kick = await app.inject({
      method: 'DELETE',
      url: `/servers/${serverId}/members/${member.id}`,
      headers: authHeader(owner)
    })
    expect(kick.statusCode).toBe(200)

    // Внутри нового TTL кэш ещё держит старый ответ — это документированное окно.
    expect((await fileGet()).statusCode).toBe(200)
    // Через 11 секунд (старый TTL был 60с) доступ обязан отозваться.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.now() + 11_000))
    expect((await fileGet()).statusCode).toBe(403)
  })
})

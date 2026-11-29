import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { signUploadUrl } from '../src/lib/auth'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Вебхуки сообществ (routes/webhooks.ts, docs/webhooks.md). Создание, список,
// правка и отзыв — только владельцу или админу сообщества; публичная отправка
// идёт без авторизации по паре id+token из адреса; в базе хранится только
// SHA-256 токена; посты пишет «бот» — настоящий пользователь с isBot.
//
// Бюджеты rate-limit одного инстанса: create — 5 за 10 минут, patch — 10 за
// 5 минут, публичный пост — 30 в минуту на вебхук. Ниже: 5 create, 5 patch,
// 13 постов — с запасом.

describe('вебхуки сообществ', () => {
  let app: FastifyInstance
  let owner: TestUser, admin: TestUser, outsider: TestUser
  let serverA: string, serverB: string
  let discussionA1: string, discussionA2: string, discussionB1: string
  let bot1: string | null = null, bot2: string | null = null
  let webhook1: { id: string; token: string }, webhook2: { id: string; token: string }
  const foreignAvatarFile = 'ffffffffffffffffffffffffffffffff.png'
  const botAvatarFile = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6.png'

  const post = (wh: { id: string; token: string }, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/v1/webhooks/${wh.id}/${wh.token}`, payload })

  beforeAll(async () => {
    app = await makeApp()
    owner = await registerUser(app)
    admin = await registerUser(app)
    outsider = await registerUser(app)
    const a = await prisma.server.create({
      data: {
        name: 'Webhooks QA A',
        ownerId: owner.id,
        memberships: {
          create: [
            { userId: owner.id },
            { userId: admin.id, role: 'admin' },
            { userId: outsider.id }
          ]
        }
      }
    })
    serverA = a.id
    const b = await prisma.server.create({
      data: {
        name: 'Webhooks QA B',
        ownerId: owner.id,
        memberships: { create: [{ userId: owner.id }] }
      }
    })
    serverB = b.id
    discussionA1 = (await prisma.discussion.create({ data: { serverId: serverA, title: 'A1', authorId: owner.id } })).id
    discussionA2 = (await prisma.discussion.create({ data: { serverId: serverA, title: 'A2', authorId: owner.id } })).id
    discussionB1 = (await prisma.discussion.create({ data: { serverId: serverB, title: 'B1', authorId: owner.id } })).id
  })

  afterAll(async () => {
    const bots = [bot1, bot2].filter((id): id is string => Boolean(id))
    if (bots.length) await prisma.post.deleteMany({ where: { authorId: { in: bots } } })
    await prisma.punishment.deleteMany({ where: { serverId: { in: [serverA, serverB] } } })
    await prisma.webhook.deleteMany({ where: { serverId: { in: [serverA, serverB] } } })
    await prisma.server.deleteMany({ where: { id: { in: [serverA, serverB] } } })
    await prisma.user.deleteMany({ where: { id: { in: [owner.id, admin.id, outsider.id, ...bots] } } })
    await closeApp(app)
  })

  it('создание: права, валидация, токен показывается ровно один раз', async () => {
    const noRights = await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/webhooks`,
      headers: authHeader(outsider),
      payload: { name: 'x', discussionId: discussionA1 }
    })
    expect(noRights.statusCode).toBe(403)

    const badName = await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/webhooks`,
      headers: authHeader(owner),
      payload: { name: 'x'.repeat(81), discussionId: discussionA1 }
    })
    expect(badName.statusCode).toBe(400)

    // Локальный /uploads/ без bot-owned proof не принимается и не оставляет
    // созданного бота после отката транзакции.
    const botsBefore = await prisma.user.count({ where: { isBot: true } })
    const badAvatar = await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/webhooks`,
      headers: authHeader(owner),
      payload: { name: 'x', discussionId: discussionA1, avatarUrl: `/uploads/${botAvatarFile}` }
    })
    expect(badAvatar.statusCode).toBe(400)
    expect(await prisma.user.count({ where: { isBot: true } })).toBe(botsBefore)

    const res1 = await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/webhooks`,
      headers: authHeader(owner),
      payload: { name: 'News', discussionId: discussionA1, avatarUrl: 'https://cdn.example/bot.png' }
    })
    expect(res1.statusCode).toBe(201)
    webhook1 = res1.json() as { id: string; token: string }
    expect(webhook1.token).toMatch(/^tvwh_[A-Za-z0-9_-]+$/)
    // Токен не хранится: в базе остался только его SHA-256.
    const row1 = await prisma.webhook.findUnique({ where: { id: webhook1.id } })
    expect(row1?.tokenHash).toBe(createHash('sha256').update(webhook1.token).digest('hex'))
    expect(row1).toMatchObject({ name: 'News', discussionId: discussionA1, revokedAt: null })
    // Посты пишет «бот»: настоящий пользователь с isBot и членством в сообществе.
    bot1 = row1?.botUserId ?? null
    expect(await prisma.user.findUnique({ where: { id: bot1 ?? 'missing' } })).toMatchObject({ isBot: true, displayName: 'News' })
    expect(await prisma.membership.findFirst({ where: { userId: bot1 ?? 'missing', serverId: serverA } })).toBeTruthy()

    // Админ сообщества (не владелец) тоже может создать.
    const res2 = await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/webhooks`,
      headers: authHeader(admin),
      payload: { name: 'Releases', discussionId: discussionA2 }
    })
    expect(res2.statusCode).toBe(201)
    webhook2 = res2.json() as { id: string; token: string }
    bot2 = (await prisma.webhook.findUnique({ where: { id: webhook2.id } }))?.botUserId ?? null
  })

  it('список: только для управляющих, токены не отдаются', async () => {
    const res = await app.inject({ method: 'GET', url: `/servers/${serverA}/webhooks`, headers: authHeader(owner) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { webhooks: Record<string, unknown>[] }
    expect(body.webhooks).toHaveLength(2)
    expect(res.body).not.toContain('tvwh_')
    expect(body.webhooks[0]).toMatchObject({ name: 'News', discussionTitle: 'A1' })
    expect((await app.inject({ method: 'GET', url: `/servers/${serverA}/webhooks`, headers: authHeader(outsider) })).statusCode).toBe(403)
  })

  it('публичная отправка: неверный токен неотличим от отсутствия, пост пишет бот', async () => {
    // Один и тот же ответ на «нет такого» и «неверный токен»: не подсказываем,
    // какие id существуют.
    const unknown = await app.inject({ method: 'POST', url: `/api/v1/webhooks/wh_missing/${webhook1.token}`, payload: { content: 'x' } })
    const wrong = await app.inject({ method: 'POST', url: `/api/v1/webhooks/${webhook1.id}/wrong-token`, payload: { content: 'x' } })
    expect(unknown.statusCode).toBe(404)
    expect(wrong.statusCode).toBe(404)
    expect(wrong.body).toBe(unknown.body)

    const ok = await post(webhook1, { content: 'Привет из интеграции' })
    expect(ok.statusCode).toBe(200)
    const postRow = await prisma.post.findUnique({ where: { id: (ok.json() as { postId: string }).postId } })
    expect(postRow).toMatchObject({ discussionId: discussionA1, authorId: bot1, content: 'Привет из интеграции', embed: null })

    // Embed-карточка: сохраняется как JSON, картинка только по https.
    const withEmbed = await post(webhook1, {
      embed: { title: 'Сборка 4.0.7', color: '#22c55e', image: 'https://cdn.example/og.png' }
    })
    expect(withEmbed.statusCode).toBe(200)
    const embedRow = await prisma.post.findUnique({ where: { id: (withEmbed.json() as { postId: string }).postId } })
    expect(JSON.parse(embedRow?.embed ?? 'null')).toMatchObject({ title: 'Сборка 4.0.7', color: '#22c55e' })

    // Валидация embed и текста: лишние ключи, плохой цвет, http-картинка,
    // пустое сообщение, перебор длины.
    expect((await post(webhook1, { embed: { title: 'x', extra: 1 } })).statusCode).toBe(400)
    expect((await post(webhook1, { embed: { title: 'x', color: 'red' } })).statusCode).toBe(400)
    expect((await post(webhook1, { embed: { image: 'http://evil.example/x.png' } })).statusCode).toBe(400)
    expect((await post(webhook1, {})).statusCode).toBe(400)
    expect((await post(webhook1, { content: 'x'.repeat(4001) })).statusCode).toBe(400)
  })

  it('чужая квота не выбивается: лимит считается на вебхук и источник', async () => {
    // 30 запросов с мусорным токеном с чужого адреса — их собственное ведро.
    for (let i = 0; i < 30; i++) {
      const spam = await app.inject({
        method: 'POST',
        url: `/api/v1/webhooks/${webhook1.id}/wrong-token`,
        remoteAddress: '203.0.113.9',
        payload: { content: 'spam' }
      })
      expect(spam.statusCode).toBe(404)
    }
    const overflow = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/${webhook1.id}/wrong-token`,
      remoteAddress: '203.0.113.9',
      payload: { content: 'spam' }
    })
    expect(overflow.statusCode).toBe(429)
    // Владелец вебхука с обычного адреса этой атакой не задет.
    expect((await post(webhook1, { content: 'живой пост' })).statusCode).toBe(200)
  })

  it('правка: имя и аватар переезжают боту, чужое сообщество запрещено', async () => {
    const noRights = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverA}/webhooks/${webhook1.id}`,
      headers: authHeader(outsider),
      payload: { name: 'Hacked' }
    })
    expect(noRights.statusCode).toBe(403)

    // Имя и аватар бота — видимая подпись постов, меняются вместе с вебхуком.
    // Чужой файл из лички нельзя «отмыть» в аватар даже с валидной чужой подписью.
    const foreignUpload = signUploadUrl(foreignAvatarFile, outsider.id)
    await prisma.directMessage.create({
      data: {
        senderId: outsider.id,
        recipientId: owner.id,
        content: '',
        attachmentUrl: `/uploads/${foreignAvatarFile}`
      }
    })
    const stolenAvatar = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverA}/webhooks/${webhook1.id}`,
      headers: authHeader(owner),
      payload: { avatarUrl: foreignUpload }
    })
    expect(stolenAvatar.statusCode).toBe(400)
    expect(await prisma.webhook.findUnique({ where: { id: webhook1.id } })).toMatchObject({
      avatarUrl: 'https://cdn.example/bot.png'
    })

    const botAvatar = signUploadUrl(botAvatarFile, bot1 ?? 'missing')
    const rename = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverA}/webhooks/${webhook1.id}`,
      headers: authHeader(owner),
      payload: { name: 'News 2', avatarUrl: botAvatar }
    })
    expect(rename.statusCode).toBe(200)
    expect(await prisma.webhook.findUnique({ where: { id: webhook1.id } })).toMatchObject({
      name: 'News 2',
      avatarUrl: `/uploads/${botAvatarFile}`
    })
    expect(await prisma.user.findUnique({ where: { id: bot1 ?? 'missing' } })).toMatchObject({
      displayName: 'News 2',
      avatarUrl: `/uploads/${botAvatarFile}`
    })

    // Перенос в сообщество, где нет прав, — способ закинуть бота в чужое
    // пространство; не выходим.
    const steal = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverA}/webhooks/${webhook1.id}`,
      headers: authHeader(outsider),
      payload: { serverId: serverB }
    })
    expect(steal.statusCode).toBe(403)

    // Легальный перенос: членство бота переезжает, посты идут в новое обсуждение.
    const move = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverA}/webhooks/${webhook1.id}`,
      headers: authHeader(owner),
      payload: { serverId: serverB, discussionId: discussionB1 }
    })
    expect(move.statusCode).toBe(200)
    expect(await prisma.membership.findFirst({ where: { userId: bot1 ?? 'missing', serverId: serverA } })).toBe(null)
    expect(await prisma.membership.findFirst({ where: { userId: bot1 ?? 'missing', serverId: serverB } })).toBeTruthy()
    const moved = await post(webhook1, { content: 'Теперь в B' })
    expect(moved.statusCode).toBe(200)
    const movedRow = await prisma.post.findUnique({ where: { id: (moved.json() as { postId: string }).postId } })
    expect(movedRow?.discussionId).toBe(discussionB1)

    // Обсуждение не из целевого сообщества — отказ.
    const wrongDiscussion = await app.inject({
      method: 'PATCH',
      url: `/servers/${serverB}/webhooks/${webhook1.id}`,
      headers: authHeader(owner),
      payload: { discussionId: discussionA1 }
    })
    expect(wrongDiscussion.statusCode).toBe(404)
  })

  it('нельзя удалить обсуждение с активным вебхуком — сначала отзовите', async () => {
    // Вебхук2 смотрит в A2: удаление молча стёрло бы интеграцию каскадом.
    const blocked = await app.inject({
      method: 'DELETE',
      url: `/discussions/${discussionA2}`,
      headers: authHeader(owner)
    })
    expect(blocked.statusCode).toBe(409)
    // Обсуждение без вебхука удаляется как обычно.
    const clean = await prisma.discussion.create({ data: { serverId: serverA, title: 'Без вебхука', authorId: owner.id } })
    const removed = await app.inject({ method: 'DELETE', url: `/discussions/${clean.id}`, headers: authHeader(owner) })
    expect(removed.statusCode).toBe(200)
  })

  it('мют бота глушит отправку, отзыв прекращает её навсегда', async () => {
    // Мют — это способ приглушить интеграцию, не отзывая токен.
    if (!bot1 || !bot2) throw new Error('webhook bots are not initialized')

    // Настоящий server ban удаляет membership. Старый token после этого не
    // должен создавать пост даже если punishment history остаётся в БД.
    const beforeServerBan = await prisma.post.count({ where: { authorId: bot2 } })
    const serverBan = await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/members/${bot2}/ban`,
      headers: authHeader(owner),
      payload: { reason: 'webhook abuse' }
    })
    expect(serverBan.statusCode).toBe(200)
    expect(await prisma.membership.findUnique({
      where: { userId_serverId: { userId: bot2, serverId: serverA } }
    })).toBeNull()
    expect((await post(webhook2, { content: 'after server ban' })).statusCode).toBe(403)
    expect(await prisma.post.count({ where: { authorId: bot2 } })).toBe(beforeServerBan)

    // Активный punishment ban проверяется и отдельно от факта членства.
    await prisma.membership.create({ data: { userId: bot2, serverId: serverA, role: 'member' } })
    expect((await post(webhook2, { content: 'still banned' })).statusCode).toBe(403)
    expect(await prisma.post.count({ where: { authorId: bot2 } })).toBe(beforeServerBan)
    expect((await app.inject({
      method: 'POST',
      url: `/servers/${serverA}/members/${bot2}/unban`,
      headers: authHeader(owner)
    })).statusCode).toBe(200)
    expect((await post(webhook2, { content: 'after unban' })).statusCode).toBe(200)

    // Глобальный бан аккаунта бота также действует на token-only endpoint.
    const beforeGlobalBan = await prisma.post.count({ where: { authorId: bot1 } })
    await prisma.user.update({
      where: { id: bot1 },
      data: { bannedAt: new Date(), bannedUntil: new Date(Date.now() + 60_000), bannedReason: 'test' }
    })
    expect((await post(webhook1, { content: 'after global ban' })).statusCode).toBe(403)
    expect(await prisma.post.count({ where: { authorId: bot1 } })).toBe(beforeGlobalBan)
    await prisma.user.update({
      where: { id: bot1 },
      data: { bannedAt: null, bannedUntil: null, bannedReason: null }
    })
    expect((await post(webhook1, { content: 'after global unban' })).statusCode).toBe(200)

    const punishment = await prisma.punishment.create({
      data: { serverId: serverB, userId: bot1 ?? 'missing', moderatorId: owner.id, type: 'mute', reason: 'шумит' }
    })
    expect((await post(webhook1, { content: 'все на форум' })).statusCode).toBe(403)
    await prisma.punishment.delete({ where: { id: punishment.id } })
    expect((await post(webhook1, { content: 'снова в эфире' })).statusCode).toBe(200)

    // Отзыв: отправка прекращается, повторный отзыв — 404, список пустеет.
    expect((await app.inject({ method: 'DELETE', url: `/servers/${serverB}/webhooks/${webhook1.id}`, headers: authHeader(owner) })).statusCode).toBe(200)
    expect((await app.inject({ method: 'DELETE', url: `/servers/${serverB}/webhooks/${webhook1.id}`, headers: authHeader(owner) })).statusCode).toBe(404)
    expect((await post(webhook1, { content: 'после отзыва' })).statusCode).toBe(410)
    expect((await app.inject({ method: 'DELETE', url: `/servers/${serverA}/webhooks/${webhook2.id}`, headers: authHeader(admin) })).statusCode).toBe(200)
    const list = await app.inject({ method: 'GET', url: `/servers/${serverA}/webhooks`, headers: authHeader(owner) })
    expect((list.json() as { webhooks: unknown[] }).webhooks).toHaveLength(0)
  })
})

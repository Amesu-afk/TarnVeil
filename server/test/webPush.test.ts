import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Уведомления в БРАУЗЕР выключены: подписаться больше нельзя, осталась только уборка
// уже созданных подписок. Проверяется именно это — что дверь закрыта, а выход открыт.
//
// Причина решения — в lib/push: показать веб-уведомление можно только системной плашкой
// ОС, у которой нет ни стилей, ни скругления. Вместо неё в вебе своя плашка в приложении,
// звук и счётчик в заголовке вкладки.

describe('уведомления браузера отключены', () => {
  let app: FastifyInstance
  let user: TestUser
  let other: TestUser

  beforeAll(async () => {
    app = await makeApp()
    user = await registerUser(app)
    other = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('подписаться больше нельзя: эндпоинта нет', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/subscribe',
      headers: authHeader(user),
      payload: { endpoint: 'https://push.example.com/s/1', keys: { p256dh: 'p', auth: 'a' } },
    })
    expect(res.statusCode).toBe(404)
  })

  it('ключа VAPID клиенту тоже больше не отдаём', async () => {
    expect((await app.inject({ method: 'GET', url: '/push/web/key' })).statusCode).toBe(404)
  })

  it('оставшуюся подписку можно снять — иначе она висела бы в базе навсегда', async () => {
    const endpoint = 'https://push.example.com/s/old'
    await prisma.webPushSubscription.create({
      data: { endpoint, p256dh: 'p', auth: 'a', userId: user.id },
    })

    const res = await app.inject({
      method: 'POST',
      url: '/push/web/unsubscribe',
      headers: authHeader(user),
      payload: { endpoint },
    })
    expect(res.statusCode).toBe(200)
    expect(await prisma.webPushSubscription.findUnique({ where: { endpoint } })).toBeNull()
  })

  it('чужую подписку снять нельзя', async () => {
    const endpoint = 'https://push.example.com/s/foreign'
    await prisma.webPushSubscription.create({
      data: { endpoint, p256dh: 'p', auth: 'a', userId: user.id },
    })

    const res = await app.inject({
      method: 'POST',
      url: '/push/web/unsubscribe',
      headers: authHeader(other),
      payload: { endpoint },
    })
    expect(res.statusCode).toBe(200) // отвечаем одинаково, чтобы не подтверждать чужой адрес
    expect(await prisma.webPushSubscription.findUnique({ where: { endpoint } })).not.toBeNull()

    await prisma.webPushSubscription.delete({ where: { endpoint } })
  })

  it('без входа отписка не работает', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/unsubscribe',
      payload: { endpoint: 'https://push.example.com/s/1' },
    })
    expect(res.statusCode).toBe(401)
  })

  it('удаление аккаунта уносит подписки за собой', async () => {
    const victim = await registerUser(app)
    const endpoint = 'https://push.example.com/s/victim'
    await prisma.webPushSubscription.create({
      data: { endpoint, p256dh: 'p', auth: 'a', userId: victim.id },
    })

    await prisma.user.delete({ where: { id: victim.id } })
    expect(await prisma.webPushSubscription.findUnique({ where: { endpoint } })).toBeNull()
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Подписки браузеров на Web Push. Главное, что здесь стережём, — перепривязка: один
// браузер = одна подписка (endpoint уникален), и если в нём вошли другим аккаунтом,
// уведомления обязаны уйти новому владельцу, а не продолжать капать прежнему.

const SUB = (suffix: string) => ({
  endpoint: `https://push.example.com/sub/${suffix}`,
  keys: { p256dh: 'BN' + 'x'.repeat(85), auth: 'y'.repeat(22) }
})

describe('подписки браузера на Web Push', () => {
  let app: FastifyInstance
  let alice: TestUser
  let bob: TestUser
  const created: string[] = []

  beforeAll(async () => {
    app = await makeApp()
    alice = await registerUser(app)
    bob = await registerUser(app)
  })

  afterAll(async () => {
    if (created.length) await prisma.webPushSubscription.deleteMany({ where: { endpoint: { in: created } } })
    await closeApp(app)
  })

  it('без токена подписаться нельзя', async () => {
    const res = await app.inject({ method: 'POST', url: '/push/web/subscribe', payload: SUB('anon') })
    expect(res.statusCode).toBe(401)
  })

  it('подписка сохраняется и привязывается к пользователю', async () => {
    const sub = SUB('alice-1')
    created.push(sub.endpoint)
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/subscribe',
      headers: authHeader(alice),
      payload: sub
    })
    expect(res.statusCode).toBe(200)

    const saved = await prisma.webPushSubscription.findUnique({ where: { endpoint: sub.endpoint } })
    expect(saved?.userId).toBe(alice.id)
    expect(saved?.p256dh).toBe(sub.keys.p256dh)
  })

  it('повторная подписка тем же браузером не плодит вторую запись', async () => {
    const sub = SUB('alice-1')
    await app.inject({ method: 'POST', url: '/push/web/subscribe', headers: authHeader(alice), payload: sub })
    const count = await prisma.webPushSubscription.count({ where: { endpoint: sub.endpoint } })
    expect(count).toBe(1)
  })

  it('вход другим аккаунтом в том же браузере перепривязывает подписку', async () => {
    const sub = SUB('alice-1')
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/subscribe',
      headers: authHeader(bob),
      payload: sub
    })
    expect(res.statusCode).toBe(200)

    const saved = await prisma.webPushSubscription.findUnique({ where: { endpoint: sub.endpoint } })
    expect(saved?.userId).toBe(bob.id)
    // У прежнего владельца этого браузера уведомлений больше нет
    const aliceSubs = await prisma.webPushSubscription.count({ where: { userId: alice.id, endpoint: sub.endpoint } })
    expect(aliceSubs).toBe(0)
  })

  it('неполную подписку не принимаем', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/subscribe',
      headers: authHeader(alice),
      payload: { endpoint: 'https://push.example.com/sub/no-keys' }
    })
    expect(res.statusCode).toBe(400)
    expect(await prisma.webPushSubscription.count({ where: { endpoint: 'https://push.example.com/sub/no-keys' } })).toBe(0)
  })

  it('адрес подписки обязан быть https', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/subscribe',
      headers: authHeader(alice),
      payload: { ...SUB('insecure'), endpoint: 'http://push.example.com/sub/insecure' }
    })
    expect(res.statusCode).toBe(400)
  })

  it('чужую подписку снять нельзя', async () => {
    const sub = SUB('alice-1') // сейчас принадлежит Бобу
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/unsubscribe',
      headers: authHeader(alice),
      payload: { endpoint: sub.endpoint }
    })
    expect(res.statusCode).toBe(200) // молча, чтобы не подсказывать чужие endpoint'ы
    expect(await prisma.webPushSubscription.count({ where: { endpoint: sub.endpoint } })).toBe(1)
  })

  it('свою подписку снять можно', async () => {
    const sub = SUB('alice-1')
    const res = await app.inject({
      method: 'POST',
      url: '/push/web/unsubscribe',
      headers: authHeader(bob),
      payload: { endpoint: sub.endpoint }
    })
    expect(res.statusCode).toBe(200)
    expect(await prisma.webPushSubscription.count({ where: { endpoint: sub.endpoint } })).toBe(0)
  })

  it('публичный ключ отдаётся без авторизации', async () => {
    const res = await app.inject({ method: 'GET', url: '/push/web/key' })
    expect(res.statusCode).toBe(200)
    // null — сервер без ключей VAPID; строка — канал настроен. Оба варианта валидны,
    // тест стережёт форму ответа: по ней клиент решает, показывать ли тумблер.
    const body = res.json() as { key: string | null }
    expect(body).toHaveProperty('key')
    expect(body.key === null || typeof body.key === 'string').toBe(true)
  })

  it('удаление аккаунта уносит подписки за собой', async () => {
    const doomed = await registerUser(app)
    const sub = SUB('doomed')
    await app.inject({ method: 'POST', url: '/push/web/subscribe', headers: authHeader(doomed), payload: sub })
    await prisma.user.delete({ where: { id: doomed.id } })
    expect(await prisma.webPushSubscription.count({ where: { endpoint: sub.endpoint } })).toBe(0)
  })
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { closeApp, makeApp, prisma, TEST_PASSWORD, uniqueUsername } from './helpers'

// Закрепление гостя — второй путь (после смены пароля), где клиент перешифровывает свой
// приватный ключ. Если пару пришлось создать заново, на сервер обязаны лечь ОБЕ её
// половины: одна лишь encPrivKey оставила бы опубликованным старый открытый ключ, в
// который собеседники продолжили бы шифровать безвозвратно.
describe('закрепление гостевого аккаунта', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  async function createGuest(): Promise<{ id: string; token: string }> {
    const res = await app.inject({ method: 'POST', url: '/auth/guest', payload: { password: TEST_PASSWORD } })
    expect(res.statusCode).toBe(201)
    const body = res.json() as { token: string; user: { id: string } }
    return { id: body.user.id, token: body.token }
  }

  it('сохраняет обе половины пары E2EE, созданной при закреплении', async () => {
    const guest = await createGuest()
    const pubKey = 'cHVibGljLWtleQ=='
    const encPrivKey = 'ZW5jcnlwdGVkLXByaXZhdGUta2V5'

    const res = await app.inject({
      method: 'POST',
      url: '/auth/claim',
      headers: { authorization: `Bearer ${guest.token}` },
      payload: {
        username: uniqueUsername('claimed'),
        password: 'Claimed-password-77!',
        encPrivKey,
        pubKey
      }
    })
    expect(res.statusCode).toBe(200)

    const stored = await prisma.user.findUnique({ where: { id: guest.id } })
    expect(stored?.isGuest).toBe(false)
    expect(stored?.pubKey).toBe(pubKey)
    expect(stored?.encPrivKey).toBe(encPrivKey)
  })

  it('не трогает уже опубликованный открытый ключ, если прислан только приватный', async () => {
    const guest = await createGuest()
    const pubKey = 'ZXhpc3RpbmctcHVibGljLWtleQ=='
    await prisma.user.update({
      where: { id: guest.id },
      data: { pubKey, encPrivKey: 'b2xkLWVuY3J5cHRlZC1wcml2YXRl' }
    })

    const res = await app.inject({
      method: 'POST',
      url: '/auth/claim',
      headers: { authorization: `Bearer ${guest.token}` },
      payload: {
        username: uniqueUsername('claimed'),
        password: 'Claimed-password-88!',
        encPrivKey: 'cmV3cmFwcGVkLXByaXZhdGU='
      }
    })
    expect(res.statusCode).toBe(200)

    const stored = await prisma.user.findUnique({ where: { id: guest.id } })
    expect(stored?.pubKey).toBe(pubKey)
    expect(stored?.encPrivKey).toBe('cmV3cmFwcGVkLXByaXZhdGU=')
  })

  it('отклоняет открытый ключ, не похожий на base64', async () => {
    const guest = await createGuest()
    const res = await app.inject({
      method: 'POST',
      url: '/auth/claim',
      headers: { authorization: `Bearer ${guest.token}` },
      payload: {
        username: uniqueUsername('claimed'),
        password: 'Claimed-password-99!',
        pubKey: 'это не ключ'
      }
    })
    expect(res.statusCode).toBe(400)

    const stored = await prisma.user.findUnique({ where: { id: guest.id } })
    expect(stored?.isGuest).toBe(true)
  })
})

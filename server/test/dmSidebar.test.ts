import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Регресс: раньше GET /dm строился из последних 200 сообщений всей лички, а /unread —
// из последних 500. Флуд в одном чате выталкивал остальные диалоги из сайдбара и
// счётчиков непрочитанного. Теперь последнее сообщение пары выбирается оконной
// функцией, а собеседники /unread — полным groupBy по входящим.
describe('сайдбар лички при флуде в одном чате', () => {
  let app: FastifyInstance
  let me: TestUser
  let quiet: TestUser // старый тихий диалог — одно сообщение
  let noisy: TestUser // активный чат, 250 сообщений подряд

  beforeAll(async () => {
    app = await makeApp()
    me = await registerUser(app)
    quiet = await registerUser(app)
    noisy = await registerUser(app)

    await prisma.directMessage.create({
      data: {
        senderId: quiet.id,
        recipientId: me.id,
        content: 'старое непрочитанное',
        createdAt: new Date('2026-01-01T00:00:00.000Z')
      }
    })

    const base = new Date('2026-07-01T00:00:00.000Z').getTime()
    await prisma.directMessage.createMany({
      data: Array.from({ length: 250 }, (_, i) => ({
        senderId: noisy.id,
        recipientId: me.id,
        content: `флуд №${i + 1}`,
        createdAt: new Date(base + i * 1000)
      }))
    })
  })

  afterAll(async () => {
    // Чистим за собой: test.db не сбрасывается между запусками, повторный прогон
    // не должен увидеть дубли этих переписок.
    await prisma.directMessage.deleteMany({ where: { recipientId: me.id } })
    await closeApp(app)
  })

  it('GET /dm показывает оба диалога, а не только зафлуженный', async () => {
    const res = await app.inject({ method: 'GET', url: '/dm', headers: authHeader(me) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      conversations: { user: { id: string }; lastContent: string; lastAt: string }[]
    }
    const ids = body.conversations.map((c) => c.user.id)
    expect(ids).toContain(noisy.id)
    expect(ids).toContain(quiet.id)

    // Свежий чат сверху, у каждого диалога — именно его последнее сообщение
    expect(ids.indexOf(noisy.id)).toBeLessThan(ids.indexOf(quiet.id))
    expect(body.conversations.find((c) => c.user.id === noisy.id)!.lastContent).toBe('флуд №250')
    expect(body.conversations.find((c) => c.user.id === quiet.id)!.lastContent).toBe('старое непрочитанное')
  })

  it('GET /unread не теряет старый непрочитанный диалог', async () => {
    const res = await app.inject({ method: 'GET', url: '/unread', headers: authHeader(me) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { dms: Record<string, number> }
    expect(body.dms[quiet.id]).toBe(1)
    expect(body.dms[noisy.id]).toBe(250)
  })
})

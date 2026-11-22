import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { createHash } from 'node:crypto'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Вход по QR-коду (routes/qrLogin.ts, docs/qr-login-draft.md). Десктоп без
// сессии рисует QR (пара id+secret), телефон с уже живой сессией подтверждает
// и прикладывает зашифрованный конверт с Master Key, десктоп забирает тикет и
// получает сессию. Здесь — весь цикл и все отказы: чужой секрет, протухший
// тикет, повторное подтверждение/использование, бан подтвердившего после
// одобрения, лимит размера конверта.
//
// Бюджеты rate-limit одного инстанса: start/approve/claim — 10 за 5 минут,
// lookup — 30 в минуту. Тестов ниже: 6 start, 7 approve, 6 claim, 5 lookup.

const EPH_PUB = 'A'.repeat(88)
const ENVELOPE = 'ENVELOPE-' + 'k'.repeat(64)

interface Started {
  id: string
  secret: string
  shortCode: string
  expiresAt: string
}

async function startTicket(app: FastifyInstance): Promise<Started> {
  const res = await app.inject({ method: 'POST', url: '/auth/qr/start', payload: { ephPub: EPH_PUB } })
  expect(res.statusCode).toBe(200)
  return res.json() as Started
}

async function expire(id: string): Promise<void> {
  await prisma.qrLoginTicket.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1_000) } })
}

describe('вход по QR-коду', () => {
  let app: FastifyInstance
  let phone: TestUser
  let main: Started

  beforeAll(async () => {
    app = await makeApp()
    phone = await registerUser(app)
  })

  afterAll(async () => {
    await prisma.qrLoginTicket.deleteMany({})
    await prisma.user.delete({ where: { id: phone.id } })
    await closeApp(app)
  })

  it('режет плохой ключ устройства и выдаёт тикет с диктуемым кодом', async () => {
    const bad = await app.inject({ method: 'POST', url: '/auth/qr/start', payload: { ephPub: 'short' } })
    expect(bad.statusCode).toBe(400)

    main = await startTicket(app)
    // Секрет — 32 случайных байта в base64url; в базе остаётся только SHA-256.
    expect(main.secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Код без похожих символов: его диктуют голосом и переписывают с экрана.
    expect(main.shortCode).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/)
    expect(new Date(main.expiresAt).getTime()).toBeGreaterThan(Date.now() + 100_000)
    const row = await prisma.qrLoginTicket.findUnique({ where: { id: main.id } })
    expect(row?.secretHash).toBe(createHash('sha256').update(main.secret).digest('hex'))

    // Опрос состояния: своя пара проходит, чужой секрет и чужой id — нет.
    const ok = await app.inject({ method: 'POST', url: '/auth/qr/status', payload: { id: main.id, secret: main.secret } })
    expect(ok.statusCode).toBe(200)
    expect((ok.json() as { status: string }).status).toBe('pending')
    const wrongSecret = await app.inject({ method: 'POST', url: '/auth/qr/status', payload: { id: main.id, secret: 'nope' } })
    expect(wrongSecret.statusCode).toBe(404)
    const wrongId = await app.inject({ method: 'POST', url: '/auth/qr/status', payload: { id: 'qr_missing', secret: main.secret } })
    expect(wrongId.statusCode).toBe(404)
  })

  it('lookup: требует входа, узнаёт тикет и по коду, полный IP не светит', async () => {
    const anon = await app.inject({ method: 'POST', url: '/auth/qr/lookup', payload: { id: main.id, secret: main.secret } })
    expect(anon.statusCode).toBe(401)

    const res = await app.inject({ method: 'POST', url: '/auth/qr/lookup', headers: authHeader(phone), payload: { id: main.id, secret: main.secret } })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { ephPub: string; ip: string | null; device: string }
    expect(body.ephPub).toBe(EPH_PUB)
    // Телефону — район и сеть, но не полный адрес нового входа.
    expect(body.ip).toMatch(/^\d+\.\d+\.\*\.\*$/)
    expect(body.ip).not.toContain('127.0.0.1')
    expect(typeof body.device).toBe('string')

    // Короткий код вводят руками: регистр и мусор вокруг не мешают.
    const byCode = await app.inject({
      method: 'POST',
      url: '/auth/qr/lookup',
      headers: authHeader(phone),
      payload: { code: ` ${main.shortCode.toLowerCase()} ` }
    })
    expect(byCode.statusCode).toBe(200)
    expect((byCode.json() as { id: string }).id).toBe(main.id)
    const unknownCode = await app.inject({ method: 'POST', url: '/auth/qr/lookup', headers: authHeader(phone), payload: { code: 'ZZZZZZ' } })
    expect(unknownCode.statusCode).toBe(404)
  })

  it('approve: требует входа, режет огромный конверт, подтверждает один раз', async () => {
    const anon = await app.inject({ method: 'POST', url: '/auth/qr/approve', payload: { id: main.id, secret: main.secret } })
    expect(anon.statusCode).toBe(401)

    const tooBig = await app.inject({
      method: 'POST',
      url: '/auth/qr/approve',
      headers: authHeader(phone),
      payload: { id: main.id, secret: main.secret, envelope: 'x'.repeat(5000) }
    })
    expect(tooBig.statusCode).toBe(400)

    const ok = await app.inject({
      method: 'POST',
      url: '/auth/qr/approve',
      headers: authHeader(phone),
      payload: { id: main.id, secret: main.secret, envelope: ENVELOPE }
    })
    expect(ok.statusCode).toBe(200)
    const row = await prisma.qrLoginTicket.findUnique({ where: { id: main.id } })
    expect(row).toMatchObject({ status: 'approved', userId: phone.id, envelope: ENVELOPE })

    // Второе подтверждение не перезаписывает первое: updateMany только из pending.
    const again = await app.inject({ method: 'POST', url: '/auth/qr/approve', headers: authHeader(phone), payload: { id: main.id, secret: main.secret } })
    expect(again.statusCode).toBe(409)
    expect((await prisma.qrLoginTicket.findUnique({ where: { id: main.id } }))?.envelope).toBe(ENVELOPE)

    // Экран подтверждения больше не показывает этот тикет как ожидающий.
    const lookup = await app.inject({ method: 'POST', url: '/auth/qr/lookup', headers: authHeader(phone), payload: { code: main.shortCode } })
    expect(lookup.statusCode).toBe(409)
  })

  it('протухший тикет везде отвечает 410 — и уже подтверждённый тоже', async () => {
    const stale = await startTicket(app)
    await expire(stale.id)
    expect((await app.inject({ method: 'POST', url: '/auth/qr/status', payload: { id: stale.id, secret: stale.secret } })).statusCode).toBe(410)
    expect((await app.inject({ method: 'POST', url: '/auth/qr/lookup', headers: authHeader(phone), payload: { id: stale.id, secret: stale.secret } })).statusCode).toBe(410)
    expect((await app.inject({ method: 'POST', url: '/auth/qr/approve', headers: authHeader(phone), payload: { id: stale.id, secret: stale.secret } })).statusCode).toBe(410)

    const late = await startTicket(app)
    await app.inject({ method: 'POST', url: '/auth/qr/approve', headers: authHeader(phone), payload: { id: late.id, secret: late.secret } })
    await expire(late.id)
    expect((await app.inject({ method: 'POST', url: '/auth/qr/claim', payload: { id: late.id, secret: late.secret } })).statusCode).toBe(410)
  })

  it('claim: без подтверждения отказ, чужой секрет отказ, обмен одноразовый', async () => {
    const fresh = await startTicket(app)
    expect((await app.inject({ method: 'POST', url: '/auth/qr/claim', payload: { id: fresh.id, secret: fresh.secret } })).statusCode).toBe(409)
    expect((await app.inject({ method: 'POST', url: '/auth/qr/claim', payload: { id: main.id, secret: 'nope' } })).statusCode).toBe(404)

    const claim = await app.inject({ method: 'POST', url: '/auth/qr/claim', payload: { id: main.id, secret: main.secret } })
    expect(claim.statusCode).toBe(200)
    const body = claim.json() as {
      token: string
      mediaToken: string | null
      envelope: string | null
      user: { id: string; username: string }
    }
    expect(body.user).toMatchObject({ id: phone.id, username: phone.username })
    expect(body.envelope).toBe(ENVELOPE)
    expect(typeof body.token).toBe('string')
    expect(typeof body.mediaToken).toBe('string')

    // Сессия из claim — обычная: /auth/me отвечает ей как входу паролем.
    const me = await app.inject({ method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${body.token}` } })
    expect(me.statusCode).toBe(200)
    expect((me.json() as { user: { username: string } }).user.username).toBe(phone.username)

    // Тикет одноразовый: статус claimed, повторный обмен не проходит.
    expect((await prisma.qrLoginTicket.findUnique({ where: { id: main.id } }))?.status).toBe('claimed')
    const status = await app.inject({ method: 'POST', url: '/auth/qr/status', payload: { id: main.id, secret: main.secret } })
    expect((status.json() as { status: string }).status).toBe('claimed')
    expect((await app.inject({ method: 'POST', url: '/auth/qr/claim', payload: { id: main.id, secret: main.secret } })).statusCode).toBe(409)
  })

  it('забаненный после подтверждения не пропускается через claim', async () => {
    const ticket = await startTicket(app)
    await app.inject({ method: 'POST', url: '/auth/qr/approve', headers: authHeader(phone), payload: { id: ticket.id, secret: ticket.secret } })
    // Пока код висел на экране, аккаунт могли забанить: вход не выдаём.
    await prisma.user.update({ where: { id: phone.id }, data: { bannedAt: new Date() } })
    const res = await app.inject({ method: 'POST', url: '/auth/qr/claim', payload: { id: ticket.id, secret: ticket.secret } })
    expect(res.statusCode).toBe(403)
    expect((res.json() as { code?: string }).code).toBe('banned')
    await prisma.user.update({ where: { id: phone.id }, data: { bannedAt: null } })
  })
})

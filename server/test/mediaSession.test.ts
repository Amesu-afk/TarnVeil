import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'
import { grantMediaPresence, revokeMediaPresence } from '../src/lib/mediaPresence'

// Раздача медиа-сессий и эндпоинт, которым SFU сверяет живость сессии на КАЖДОМ
// подключении к звонку. Секреты TarnMedia в vitest.config.ts не задаются (там только
// общие) — выставляем их здесь и убираем за собой.

const CONTROL_SECRET = 'test-control-secret-not-for-production-use-32+'
const previous: Record<string, string | undefined> = {}

function setEnv(name: string, value: string) {
  previous[name] = process.env[name]
  process.env[name] = value
}

describe('медиа-сессии', () => {
  let app: FastifyInstance
  let user: TestUser
  let outsider: TestUser
  let privateVoiceChannelId: string
  let publicVoiceChannelId: string

  beforeAll(async () => {
    setEnv('TARNMEDIA_CONTROL_SECRET', CONTROL_SECRET)
    setEnv('TARNMEDIA_JWT_SECRET', 'test-tarnmedia-jwt-secret-long-enough-for-hs256')
    setEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')
    app = await makeApp()
    user = await registerUser(app)
    outsider = await registerUser(app)
    const server = await prisma.server.create({
      data: { name: `media_access_${Date.now()}`, ownerId: outsider.id },
    })
    await prisma.membership.create({ data: { userId: user.id, serverId: server.id, role: 'member' } })
    const privateVoice = await prisma.channel.create({
      data: { name: 'Приватный голос', type: 'voice', isPrivate: true, serverId: server.id },
    })
    const publicVoice = await prisma.channel.create({
      data: { name: 'Публичный голос', type: 'voice', isPrivate: false, serverId: server.id },
    })
    privateVoiceChannelId = privateVoice.id
    publicVoiceChannelId = publicVoice.id
  })

  afterAll(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await closeApp(app)
  })

  const validate = async (payload: unknown, secret: string | null = CONTROL_SECRET) => {
    const value = (payload ?? {}) as { userId?: string; sessionId?: string }
    const sessionId = value.sessionId ?? (value.userId
      ? (await prisma.session.findFirst({ where: { userId: value.userId }, select: { id: true } }))?.id ?? 'missing-session'
      : undefined)
    return app.inject({
      method: 'POST',
      url: '/internal/tarnmedia/validate',
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
      payload: { ...value, sessionId } as object,
    })
  }

  describe('сверка сессии со стороны SFU', () => {
    it('подтверждает живую сессию', async () => {
      const res = await validate({ userId: user.id, sessionVersion: 0 })
      expect(res.statusCode).toBe(204)
    })

    it('без авторизации не отвечает ничего полезного', async () => {
      expect((await validate({ userId: user.id, sessionVersion: 0 }, null)).statusCode).toBe(401)
    })

    it('чужой секрет не подходит', async () => {
      const res = await validate({ userId: user.id, sessionVersion: 0 }, 'x'.repeat(45))
      expect(res.statusCode).toBe(401)
    })

    it('отвергает устаревшую версию сессии', async () => {
      const res = await validate({ userId: user.id, sessionVersion: 1 })
      expect(res.statusCode).toBe(403)
    })

    it('отвергает несуществующего пользователя', async () => {
      const res = await validate({ userId: 'нет-такого-пользователя', sessionVersion: 0 })
      expect(res.statusCode).toBe(403)
    })

    it('отвергает удалённую сессию устройства', async () => {
    const session = await prisma.session.create({ data: { userId: user.id } })
    await prisma.session.delete({ where: { id: session.id } })
    const res = await validate({ userId: user.id, sessionVersion: 0, sessionId: session.id })
    expect(res.statusCode).toBe(403)
  })

  it.each([
      ['без тела', {}],
      ['без версии сессии', { userId: 'x' }],
      ['версия строкой', { userId: 'x', sessionVersion: '0' }],
      ['дробная версия', { userId: 'x', sessionVersion: 0.5 }],
      ['отрицательная версия', { userId: 'x', sessionVersion: -1 }],
    ])('отвергает некорректный запрос: %s', async (_name, payload) => {
      expect((await validate(payload)).statusCode).toBe(400)
    })

    // Бан должен закрывать доступ к звонку немедленно, не дожидаясь истечения токена.
    it('отвергает забаненного пользователя, даже если версия сессии совпала', async () => {
      await prisma.user.update({
        where: { id: outsider.id },
        data: { bannedAt: new Date(), bannedUntil: null, bannedReason: 'тест' },
      })
      try {
        const res = await validate({ userId: outsider.id, sessionVersion: 0 })
        expect(res.statusCode).toBe(403)
      } finally {
        await prisma.user.update({
          where: { id: outsider.id },
          data: { bannedAt: null, bannedUntil: null, bannedReason: null },
        })
      }
    })
  })

  describe('выдача сессии клиенту', () => {
    it('без токена доступа нет', async () => {
      const res = await app.inject({ method: 'GET', url: '/media/session?room=dmcall:a_b' })
      expect(res.statusCode).toBe(401)
    })

    it('без параметра комнаты — 400', async () => {
      const res = await app.inject({ method: 'GET', url: '/media/session', headers: authHeader(user) })
      expect(res.statusCode).toBe(400)
    })

    it('некорректное имя комнаты — 400', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/media/session?room=${'a'.repeat(200)}`,
        headers: authHeader(user),
      })
      expect(res.statusCode).toBe(400)
    })

    // Имя dmcall-комнаты вычислимо из публичного presence, поэтому само по себе
    // участия в звонке не доказывает — нужен грант, выданный при приглашении.
    it('комната звонка без гранта — 403', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/media/session?room=dmcall:${user.id}_${outsider.id}`,
        headers: authHeader(user),
      })
      expect(res.statusCode).toBe(403)
    })

    it('несуществующий канал — 404', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/media/session?room=нет-такого-канала',
        headers: authHeader(user),
      })
      expect(res.statusCode).toBe(404)
    })

    it('приватный voice не получает media JWT даже при наличии media presence', async () => {
      // Presence — необходимое, но не достаточное условие. Подделанный/оставшийся
      // presence не должен обойти текущую роль участника.
      grantMediaPresence(privateVoiceChannelId, user.id, 'forged-socket')
      try {
        const res = await app.inject({
          method: 'GET',
          url: `/media/session?room=${privateVoiceChannelId}`,
          headers: authHeader(user),
        })
        expect(res.statusCode).toBe(403)
      } finally {
        revokeMediaPresence(privateVoiceChannelId, user.id, 'forged-socket')
      }
    })

    it('публичный voice по-прежнему выдаёт сессию участнику с presence', async () => {
      grantMediaPresence(publicVoiceChannelId, user.id, 'test-socket')
      try {
        const res = await app.inject({
          method: 'GET',
          url: `/media/session?room=${publicVoiceChannelId}`,
          headers: authHeader(user),
        })
        expect(res.statusCode).toBe(200)
      } finally {
        revokeMediaPresence(publicVoiceChannelId, user.id, 'test-socket')
      }
    })
  })
})

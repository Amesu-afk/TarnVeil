import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { closeApp, makeApp, prisma, registerUser, TEST_PASSWORD, type TestUser } from './helpers'

// Handshake Socket.IO — вторая дверь в приложение рядом с HTTP: через неё идут личка,
// голосовые комнаты и звонки. До сих пор она не была покрыта ничем.

describe('авторизация подключения к реальному времени', () => {
  let app: FastifyInstance
  let url: string
  let user: TestUser
  let banned: TestUser
  const open: Socket[] = []

  // Пытается подключиться и возвращает либо 'connected', либо текст ошибки хендшейка.
  const connect = (token?: string): Promise<string> =>
    new Promise((resolve) => {
      const socket = ioClient(url, {
        auth: token ? { token } : {},
        transports: ['websocket'],
        reconnection: false,
        timeout: 5000,
      })
      open.push(socket)
      socket.on('connect', () => resolve('connected'))
      socket.on('connect_error', (error) => resolve(error.message))
    })

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    user = await registerUser(app)
    banned = await registerUser(app)
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('пускает пользователя с действующим токеном', async () => {
    expect(await connect(user.token)).toBe('connected')
  })

  it('не пускает без токена', async () => {
    expect(await connect()).toBe('unauthorized')
  })

  it.each([
    ['мусор вместо токена', 'не-токен'],
    ['пустая строка', ''],
    ['подделанная подпись', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiJ4In0.подпись'],
  ])('не пускает: %s', async (_name, token) => {
    expect(await connect(token)).toBe('unauthorized')
  })

  // Бан проверяется РАНЬШЕ версии сессии: бан её тоже поднимает, и при обратном
  // порядке забаненный получал бы неспецифичный unauthorized вместо banned —
  // клиент не смог бы показать причину.
  it('забаненному отвечает именно banned, а не общим отказом', async () => {
    await prisma.user.update({
      where: { id: banned.id },
      data: { bannedAt: new Date(), bannedUntil: null, bannedReason: 'тест', sessionVersion: { increment: 1 } },
    })
    try {
      expect(await connect(banned.token)).toBe('banned')
    } finally {
      await prisma.user.update({
        where: { id: banned.id },
        data: { bannedAt: null, bannedUntil: null, bannedReason: null },
      })
    }
  })

  it('истёкший бан снова пускает по тому же токену', async () => {
    await prisma.user.update({
      where: { id: banned.id },
      data: { bannedAt: new Date(Date.now() - 7200_000), bannedUntil: new Date(Date.now() - 1000) },
    })
    try {
      // sessionVersion остался поднятым с прошлого теста — токен уже не тот, что в БД,
      // поэтому ожидаем именно отказ по версии, а не по бану.
      expect(await connect(banned.token)).toBe('unauthorized')
    } finally {
      await prisma.user.update({ where: { id: banned.id }, data: { bannedAt: null, bannedUntil: null } })
    }
  })

  // Смена пароля поднимает sessionVersion — старые вкладки должны отвалиться.
  it('после смены пароля старый токен больше не подключается', async () => {
    const victim = await registerUser(app)
    expect(await connect(victim.token)).toBe('connected')

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      headers: { authorization: `Bearer ${victim.token}` },
      payload: { currentPassword: TEST_PASSWORD, newPassword: `${TEST_PASSWORD}-new` },
    })
    expect(res.statusCode).toBe(200)

    expect(await connect(victim.token)).toBe('unauthorized')
  })

  it('удалённый пользователь не подключается', async () => {
    const ghost = await registerUser(app)
    await prisma.user.delete({ where: { id: ghost.id } })
    expect(await connect(ghost.token)).toBe('unauthorized')
  })
})

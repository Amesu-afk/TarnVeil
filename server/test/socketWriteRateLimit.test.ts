import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'
import { resetWriteLimits, takeWriteToken } from '../src/socket/writeRateLimit'

// Отправка по сокету пишет строку в БД и будит пуш у получателя. Общий анти-флуд
// (50 событий в секунду НА СОКЕТ) от записи в темпе цикла не защищает: сокетов один
// аккаунт открывает сколько угодно. Здесь проверяется проводка настоящего потолка —
// на пользователя — и то, что отказ СЛЫШЕН: молча отброшенное событие клиент ждёт
// 15 секунд и потом винит связь.
//
// Запас расходуется прямо через модуль лимита, а не двумя десятками настоящих
// отправок. Двадцать записей в БД идут дольше секунды, за которую запас успевает
// пополниться, — тест на таком «расходе» проходил бы или падал по скорости диска.
// Арифметику ведра проверяет src/socket/writeRateLimit.test.ts с подставленным
// временем; здесь важно другое — что путь сокета вообще спрашивает разрешение.

type SendResult = { ok: true; message: { id: string } } | { ok: false; error: string }

describe('лимит записи по сокету', () => {
  let app: FastifyInstance
  let url: string
  let sender: TestUser
  let friend: TestUser
  let other: TestUser
  const open: Socket[] = []

  const connect = (user: TestUser): Promise<Socket> =>
    new Promise((resolve, reject) => {
      const socket = ioClient(url, {
        auth: { token: user.token },
        transports: ['websocket'],
        reconnection: false,
        timeout: 5000,
      })
      open.push(socket)
      socket.on('connect', () => resolve(socket))
      socket.on('connect_error', reject)
    })

  let counter = 0
  const send = (socket: Socket, recipientId: string): Promise<SendResult> =>
    new Promise((resolve) => {
      counter += 1
      // Ответ обязан прийти БЫСТРО. Четыре секунды здесь не запас терпения, а проверка:
      // «без ответа» означает, что событие отбросили молча, и тест это поймает.
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit(
        'dm_send',
        { recipientId, content: `сообщение ${counter}`, clientId: `rl:${counter}:${Date.now()}` },
        (result: SendResult) => {
          clearTimeout(timer)
          resolve(result)
        }
      )
    })

  // Опустошает запас этого человека, не трогая ни сокет, ни БД.
  const exhaust = (userId: string): void => {
    for (let guard = 0; guard < 1000; guard += 1) {
      if (!takeWriteToken(userId).allowed) return
    }
    throw new Error('запас не кончился — лимит не работает вовсе')
  }

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    sender = await registerUser(app)
    friend = await registerUser(app)
    other = await registerUser(app)
    await prisma.friendship.createMany({
      data: [
        { requesterId: sender.id, addresseeId: friend.id, status: 'accepted' },
        { requesterId: other.id, addresseeId: friend.id, status: 'accepted' },
      ],
    })
  })

  beforeEach(resetWriteLimits)

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('обычную отправку пропускает', async () => {
    const socket = await connect(sender)
    expect((await send(socket, friend.id)).ok).toBe(true)
    socket.close()
  })

  it('за потолком отказывает понятными словами, а не молчанием', async () => {
    const socket = await connect(sender)
    exhaust(sender.id)

    const denied = await send(socket, friend.id)
    expect(denied.ok).toBe(false)
    // Не «без ответа»: отказ пришёл сразу и объясняет причину, а не оставляет человека
    // ждать таймаута с сообщением про связь.
    expect((denied as { error: string }).error).toMatch(/Слишком часто/)
    expect((denied as { error: string }).error).toMatch(/\d+ с/)

    socket.close()
  })

  it('отказанное сообщение не доходит до базы', async () => {
    const socket = await connect(sender)
    const before = await prisma.directMessage.count({ where: { senderId: sender.id } })
    exhaust(sender.id)

    expect((await send(socket, friend.id)).ok).toBe(false)
    expect(await prisma.directMessage.count({ where: { senderId: sender.id } })).toBe(before)

    socket.close()
  })

  it('второе соединение того же человека не даёт обойти потолок', async () => {
    const first = await connect(sender)
    const second = await connect(sender)
    exhaust(sender.id)

    // Ровно та дыра, которую не закрывает счётчик на сокет: открыть вторую вкладку.
    expect((await send(second, friend.id)).ok).toBe(false)

    first.close()
    second.close()
  })

  it('чужой потолок не расходуется — сосед пишет как обычно', async () => {
    const mine = await connect(sender)
    const theirs = await connect(other)
    exhaust(sender.id)

    expect((await send(mine, friend.id)).ok).toBe(false)
    expect((await send(theirs, friend.id)).ok).toBe(true)

    mine.close()
    theirs.close()
  })
})

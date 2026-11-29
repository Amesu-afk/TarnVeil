import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Отправка личных сообщений идёт по сокету, а не по HTTP, — до сих пор этот путь
// не был покрыт ничем, хотя это самая используемая функция приложения.

type SendResult = { ok: true; message: { id: string; content: string } } | { ok: false; error: string }

const E2EE_BLOB = 'e2e:v1:' + Buffer.alloc(64).toString('base64')
const LONG_E2EE_BLOB = 'e2e:v1:' + Buffer.alloc(1900).toString('base64')

describe('отправка личных сообщений по сокету', () => {
  let app: FastifyInstance
  let url: string
  let sender: TestUser
  let friend: TestUser
  let stranger: TestUser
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

  const send = (socket: Socket, payload: Record<string, unknown>): Promise<SendResult> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit('dm_send', payload, (result: SendResult) => {
        clearTimeout(timer)
        resolve(result)
      })
    })

  const edit = (socket: Socket, payload: Record<string, unknown>): Promise<SendResult> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, error: 'без ответа' }), 4000)
      socket.emit('dm_edit', payload, (result: SendResult) => {
        clearTimeout(timer)
        resolve(result)
      })
    })

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    sender = await registerUser(app)
    friend = await registerUser(app)
    stranger = await registerUser(app)
    await prisma.friendship.create({
      data: { requesterId: sender.id, addresseeId: friend.id, status: 'accepted' },
    })
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('доставляет сообщение другу и подтверждает отправителю', async () => {
    const senderSocket = await connect(sender)
    const friendSocket = await connect(friend)

    const delivered = new Promise<{ content: string } | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 3000)
      friendSocket.once('dm_message', (message: { content: string }) => {
        clearTimeout(timer)
        resolve(message)
      })
    })

    const result = await send(senderSocket, { recipientId: friend.id, content: 'привет, друг' })
    expect(result.ok).toBe(true)
    expect(await delivered).toMatchObject({ content: 'привет, друг' })

    senderSocket.close()
    friendSocket.close()
  })

  // Личка — только между друзьями: иначе кто угодно писал бы кому угодно.
  it('не даёт написать не-другу', async () => {
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, { recipientId: stranger.id, content: 'привет' })

    expect(result).toMatchObject({ ok: false })
    expect(await prisma.directMessage.count({ where: { senderId: sender.id, recipientId: stranger.id } })).toBe(0)

    senderSocket.close()
  })

  it('не даёт написать самому себе', async () => {
    const senderSocket = await connect(sender)
    expect(await send(senderSocket, { recipientId: sender.id, content: 'сам себе' })).toMatchObject({ ok: false })
    senderSocket.close()
  })

  it('отвергает пустое сообщение без вложения', async () => {
    const senderSocket = await connect(sender)
    expect(await send(senderSocket, { recipientId: friend.id, content: '   ' })).toMatchObject({ ok: false })
    senderSocket.close()
  })

  it('отвергает текст длиннее лимита обычного сообщения', async () => {
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, { recipientId: friend.id, content: 'я'.repeat(2001) })
    expect(result).toMatchObject({ ok: false })
    senderSocket.close()
  })

  // Клиент шифрует текст сам (префикс e2e:), шифроблоб длиннее открытого текста —
  // поэтому для него лимит выше.
  it('пропускает длинное E2E-сообщение, которое не прошло бы как открытый текст', async () => {
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, { recipientId: friend.id, content: LONG_E2EE_BLOB })
    expect(result.ok).toBe(true)
    senderSocket.close()
  })

  it('считает обычный текст с похожим префиксом обычным текстом', async () => {
    const senderSocket = await connect(sender)
    for (const content of ['e2e:обычный текст', 'e2e:v1:AAA', 'e2e:v1:' + '!'.repeat(40)]) {
      const result = await send(senderSocket, { recipientId: friend.id, content })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.error)
      expect(result.message.content).toBe(content)
      const stored = await prisma.directMessage.findUniqueOrThrow({ where: { id: result.message.id } })
      expect(stored.content).not.toBe(content)
      expect(stored.content.startsWith('enc:v1:')).toBe(true)
    }
    senderSocket.close()
  })

  it('не позволяет обойти лимит обычного текста неверным E2EE-префиксом', async () => {
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, {
      recipientId: friend.id,
      content: 'e2e:v1:' + 'A'.repeat(2500) + '!'
    })
    expect(result).toMatchObject({ ok: false })
    senderSocket.close()
  })

  // Повторная отправка того же clientId (реконнект, ретрай) не должна создавать
  // второе сообщение — на этом же построено схлопывание дублей на клиенте.
  it('повторная отправка с тем же clientId не создаёт дубль', async () => {
    const senderSocket = await connect(sender)
    const clientId = `test-${Date.now()}-idempotent`

    const first = await send(senderSocket, { recipientId: friend.id, content: 'однажды', clientId })
    const second = await send(senderSocket, { recipientId: friend.id, content: 'однажды', clientId })

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    if (first.ok && second.ok) expect(second.message.id).toBe(first.message.id)
    expect(await prisma.directMessage.count({ where: { senderId: sender.id, clientId } })).toBe(1)

    senderSocket.close()
  })

  it('отвергает некорректный clientId', async () => {
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, { recipientId: friend.id, content: 'текст', clientId: 'а б в' })
    expect(result).toMatchObject({ ok: false })
    senderSocket.close()
  })

  // Ответ можно построить только на сообщение из этой же переписки — иначе через
  // превью ответа утекал бы чужой текст.
  it('не даёт ответить на сообщение из чужой переписки', async () => {
    const foreign = await prisma.directMessage.create({
      data: { senderId: stranger.id, recipientId: stranger.id, content: 'чужой секрет' },
      select: { id: true },
    })
    const senderSocket = await connect(sender)

    const result = await send(senderSocket, {
      recipientId: friend.id,
      content: 'подсмотрел?',
      replyToId: foreign.id,
    })
    expect(result).toMatchObject({ ok: false })

    await prisma.directMessage.delete({ where: { id: foreign.id } })
    senderSocket.close()
  })

  // Секретный поток — только E2EE. Открытый текст туда не пускаем: иначе один
  // старый клиент молча превратил бы «секретный» чат в облачный.
  it('не принимает открытый текст в секретный поток', async () => {
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, {
      recipientId: friend.id,
      content: 'открытый текст',
      thread: 'secret',
    })
    expect(result).toMatchObject({ ok: false })
    expect(
      await prisma.directMessage.count({ where: { senderId: sender.id, recipientId: friend.id, thread: 'secret' } })
    ).toBe(0)
    senderSocket.close()
  })

  // Секретный поток живёт отдельно от обычного: сообщение не должно попасть
  // в облачную историю и не должно шифроваться сервером повторно.
  it('отвергает неверный E2EE-префикс в секретном потоке', async () => {
    const senderSocket = await connect(sender)
    const before = await prisma.directMessage.count({
      where: { senderId: sender.id, recipientId: friend.id, thread: 'secret' }
    })
    const result = await send(senderSocket, {
      recipientId: friend.id,
      content: 'e2e:v1:AAA',
      thread: 'secret',
    })
    expect(result).toMatchObject({ ok: false })
    expect(
      await prisma.directMessage.count({ where: { senderId: sender.id, recipientId: friend.id, thread: 'secret' } })
    ).toBe(before)
    senderSocket.close()
  })

  it('хранит E2EE-сообщение в отдельном потоке как есть', async () => {
    const senderSocket = await connect(sender)
    const blob = E2EE_BLOB
    const result = await send(senderSocket, { recipientId: friend.id, content: blob, thread: 'secret' })
    expect(result.ok).toBe(true)

    const stored = await prisma.directMessage.findFirst({
      where: { senderId: sender.id, recipientId: friend.id, thread: 'secret' },
      orderBy: { createdAt: 'desc' },
    })
    expect(stored?.content).toBe(blob)
    expect(result.ok && result.message.content).toBe(blob)
    senderSocket.close()
  })

  // Цитата не должна перетаскивать текст между потоками: обычный чат не увидит
  // секретное сообщение и наоборот.
  it('принимает корректный E2EE v1 при редактировании', async () => {
    // Окно write-rate-limit — см. комментарий у следующего теста.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const senderSocket = await connect(sender)
    const sent = await send(senderSocket, { recipientId: friend.id, content: 'до редактирования' })
    expect(sent.ok).toBe(true)
    if (!sent.ok) throw new Error(sent.error)

    const edited = await edit(senderSocket, { messageId: sent.message.id, content: LONG_E2EE_BLOB })
    expect(edited.ok).toBe(true)
    if (!edited.ok) throw new Error(edited.error)
    expect(edited.message.content).toBe(LONG_E2EE_BLOB)
    expect((await prisma.directMessage.findUniqueOrThrow({ where: { id: sent.message.id } })).content).toBe(LONG_E2EE_BLOB)
    senderSocket.close()
  })

  it('при редактировании неверный E2EE-префикс считается обычным текстом', async () => {
    // Как и у следующего сценария: предудущие тесты делают много записей подряд,
    // а ведро write-rateLimit общее на пользователя — ждём окно, иначе иногда
    // ловим throttle вместо проверяемого поведения (flaky в полном прогоне).
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const senderSocket = await connect(sender)
    const sent = await send(senderSocket, { recipientId: friend.id, content: 'до редактирования' })
    expect(sent.ok, sent.ok ? '' : sent.error).toBe(true)
    if (!sent.ok) throw new Error(sent.error)

    const content = 'e2e:v1:AAA'
    const edited = await edit(senderSocket, { messageId: sent.message.id, content })
    expect(edited.ok, edited.ok ? '' : 'error' in edited ? edited.error : '').toBe(true)
    if (!edited.ok) throw new Error(edited.error)
    expect(edited.message.content).toBe(content)
    const stored = await prisma.directMessage.findUniqueOrThrow({ where: { id: sent.message.id } })
    expect(stored.content).not.toBe(content)
    expect(stored.content.startsWith('enc:v1:')).toBe(true)
    senderSocket.close()
  })

  it('не позволяет заменить секретный E2EE-текст неверным префиксом', async () => {
    // Предыдущие сценарии намеренно делают много записей подряд; ждём окно
    // socket write-rate-limit, чтобы проверять именно E2EE, а не throttle.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const senderSocket = await connect(sender)
    const sent = await send(senderSocket, { recipientId: friend.id, content: E2EE_BLOB, thread: 'secret' })
    expect(sent.ok, sent.ok ? '' : sent.error).toBe(true)
    if (!sent.ok) throw new Error(sent.error)

    const edited = await edit(senderSocket, { messageId: sent.message.id, content: 'e2e:v1:AAA' })
    expect(edited).toMatchObject({ ok: false })
    expect((await prisma.directMessage.findUniqueOrThrow({ where: { id: sent.message.id } })).content).toBe(E2EE_BLOB)
    senderSocket.close()
  })

  it('не даёт ответить на сообщение из другого потока', async () => {
    const secret = await prisma.directMessage.create({
      data: { senderId: sender.id, recipientId: friend.id, thread: 'secret', content: E2EE_BLOB },
      select: { id: true },
    })
    const senderSocket = await connect(sender)
    const result = await send(senderSocket, {
      recipientId: friend.id,
      content: 'ответ в обычном',
      replyToId: secret.id,
    })
    expect(result).toMatchObject({ ok: false })
    await prisma.directMessage.delete({ where: { id: secret.id } })
    senderSocket.close()
  })

  // Отметка «прочитано» — событие, которое получает ДРУГОЙ человек. refId приходит
  // от клиента, и без проверки собеседника любой мог бы подделывать «прочитал»
  // произвольному пользователю, включая секретный поток.
  it('не доставляет «прочитано» постороннему', async () => {
    const senderSocket = await connect(sender)
    const strangerSocket = await connect(stranger)

    // Контроль: реальный собеседник событие получает.
    const realEvent = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 3000)
      senderSocket.once('dm_read', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    const realRead = await app.inject({
      method: 'POST',
      url: '/read',
      headers: { authorization: `Bearer ${friend.token}` },
      payload: { kind: 'dm', refId: sender.id },
    })
    expect(realRead.statusCode).toBe(200)
    expect(await realEvent).toBe(true)

    // Подделка: тот же пользователь шлёт «прочитано» постороннему — событие не приходит.
    let spurious = false
    strangerSocket.once('dm_read', () => {
      spurious = true
    })
    const fakeRead = await app.inject({
      method: 'POST',
      url: '/read',
      headers: { authorization: `Bearer ${friend.token}` },
      payload: { kind: 'dm', refId: stranger.id },
    })
    expect(fakeRead.statusCode).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(spurious).toBe(false)

    senderSocket.close()
    strangerSocket.close()
  })
})

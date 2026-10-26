import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Пропущенный звонок обязан оставлять след в переписке. Смысл проверки не в самой записи,
// а в том, что человек УЗНАЕТ о звонке: приложение было закрыто, уведомление он мог не
// увидеть, а больше звонок нигде не хранится — он живёт в памяти процесса, пока идут гудки.
// Поэтому здесь же проверяется, что запись попадает в счётчик непрочитанного и в список
// диалогов: именно это и есть индикация «вам звонили».

describe('пропущенный звонок виден после того, как всё закончилось', () => {
  let app: FastifyInstance
  let url: string
  let caller: TestUser
  let callee: TestUser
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
      socket.on('connect', () => socket.timeout(5000).emit('call_list', null, (error: Error | null) => error ? reject(error) : resolve(socket)))
      socket.on('connect_error', reject)
    })

  const waitFor = (socket: Socket, event: string, ms = 2500): Promise<unknown | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      socket.once(event, (payload: unknown) => {
        clearTimeout(timer)
        resolve(payload ?? {})
      })
    })

  const missedCalls = (from: string, to: string) =>
    prisma.directMessage.findMany({
      where: { senderId: from, recipientId: to, kind: 'missed_call' },
      orderBy: { createdAt: 'asc' },
    })

  beforeAll(async () => {
    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    caller = await registerUser(app)
    callee = await registerUser(app)
    await prisma.friendship.create({
      data: { requesterId: caller.id, addresseeId: callee.id, status: 'accepted' },
    })
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    await closeApp(app)
  })

  it('до звонка в переписке пусто', async () => {
    expect(await missedCalls(caller.id, callee.id)).toHaveLength(0)
  })

  it('вызываемого разбудить нечем — след остаётся, иначе о звонке не узнает никто', async () => {
    const socket = await connect(caller)
    // Вызываемый не подключён: остаётся комната ожидания и запись о пропущенном.
    socket.emit('call_invite', { toUserId: callee.id })
    expect(await waitFor(socket, 'call_waiting')).toMatchObject({ reason: 'offline' })

    // Запись создаётся вне обработки события — ждём её появления, а не «одного тика».
    const found = await waitForRecord(() => missedCalls(caller.id, callee.id))
    expect(found).toHaveLength(1)
    expect(found[0].content).toBe('') // текст рисует клиент, at-rest шифровать нечего
    socket.close()
  })

  it('пропущенный считается непрочитанным — это и есть индикация', async () => {
    const res = await app.inject({ method: 'GET', url: '/unread', headers: authHeader(callee) })
    expect(res.statusCode).toBe(200)
    expect(res.json().dms[caller.id]).toBe(1)
  })

  it('диалог с пропущенным появляется в списке с пометкой вида записи', async () => {
    const res = await app.inject({ method: 'GET', url: '/dm', headers: authHeader(callee) })
    const convo = res.json().conversations.find((c: { user: { id: string } }) => c.user.id === caller.id)
    expect(convo).toBeTruthy()
    // Без lastKind клиент показал бы пустую строку вместо «Пропущенный звонок»
    expect(convo.lastKind).toBe('missed_call')
    expect(convo.lastContent).toBe('')
  })

  it('звонивший бросил трубку до ответа — тоже пропущенный', async () => {
    const before = (await missedCalls(caller.id, callee.id)).length
    const callerSocket = await connect(caller)
    const calleeSocket = await connect(callee)

    callerSocket.emit('call_invite', { toUserId: callee.id })
    expect(await waitFor(calleeSocket, 'incoming_call')).toBeTruthy()

    callerSocket.emit('call_cancel', { toUserId: callee.id })
    expect(await waitFor(calleeSocket, 'call_canceled')).toBeTruthy()

    const after = await waitForRecord(() => missedCalls(caller.id, callee.id), before + 1)
    expect(after).toHaveLength(before + 1)
    callerSocket.close()
    calleeSocket.close()
  })

  it('отклонённый звонок пропущенным НЕ считается — его видели и на него ответили', async () => {
    const before = (await missedCalls(caller.id, callee.id)).length
    const callerSocket = await connect(caller)
    const calleeSocket = await connect(callee)

    callerSocket.emit('call_invite', { toUserId: callee.id })
    expect(await waitFor(calleeSocket, 'incoming_call')).toBeTruthy()

    calleeSocket.emit('call_decline', { toUserId: caller.id })
    expect(await waitFor(callerSocket, 'call_declined')).toBeTruthy()

    await new Promise((r) => setTimeout(r, 300))
    expect(await missedCalls(caller.id, callee.id)).toHaveLength(before)
    callerSocket.close()
    calleeSocket.close()
  })

  it('обычная переписка остаётся обычной', async () => {
    const socket = await connect(caller)
    const ack = await new Promise<{ ok: boolean; message?: { kind?: string } }>((resolve) => {
      socket.emit('dm_send', { recipientId: callee.id, content: 'привет' }, resolve)
    })
    expect(ack.ok).toBe(true)
    expect(ack.message?.kind).toBe('text')
    socket.close()
  })
})

// Запись о пропущенном создаётся асинхронно, «в фоне» обработчика звонка (падение
// на ней не должно ронять сигналинг), поэтому ждём её появления, а не проверяем сразу.
async function waitForRecord<T>(read: () => Promise<T[]>, expected = 1, ms = 3000): Promise<T[]> {
  const deadline = Date.now() + ms
  let rows = await read()
  while (rows.length < expected && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
    rows = await read()
  }
  return rows
}

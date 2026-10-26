import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Звонок в НЕАКТИВНУЮ, но живую вкладку.
//
// Клиент шлёт app_state { foreground: false } для любой невидимой вкладки — например,
// когда открыт второй чат в соседней вкладке того же браузера. Раньше сервер трактовал
// это как «клиента не добудиться» и, не найдя подписки на push, отвечал звонящему
// «недоступен» мгновенно. При этом сокет был живой и звонок принять было можно.

describe('звонок доходит в неактивную вкладку', () => {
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

  it('вкладка свёрнута, подписки на уведомления нет — звонок всё равно приходит', async () => {
    const callerSocket = await connect(caller)
    const calleeSocket = await connect(callee)

    // Вкладка ушла в фон (как соседняя вкладка того же браузера)
    calleeSocket.emit('app_state', { foreground: false })
    await new Promise((r) => setTimeout(r, 200))

    const incoming = waitFor(calleeSocket, 'incoming_call')
    const ringing = waitFor(callerSocket, 'call_ringing')
    const unavailable = waitFor(callerSocket, 'call_unavailable', 1500)

    callerSocket.emit('call_invite', { toUserId: callee.id })

    expect(await incoming).toBeTruthy()
    expect(await ringing).toBeTruthy()
    expect(await unavailable).toBeNull() // «недоступен» звонящий получить не должен

    callerSocket.close()
    calleeSocket.close()
  })

  it('вернувшись во вкладку, звонок получаешь ещё раз — событие могло не дойти', async () => {
    const callerSocket = await connect(caller)
    const calleeSocket = await connect(callee)
    calleeSocket.emit('app_state', { foreground: false })
    await new Promise((r) => setTimeout(r, 200))

    callerSocket.emit('call_invite', { toUserId: callee.id })
    expect(await waitFor(calleeSocket, 'incoming_call')).toBeTruthy()

    // Замороженный клиент (Android-WebView) первое событие мог потерять — при
    // возвращении звонок должен доехать повторно, иначе он пропадёт молча.
    const again = waitFor(calleeSocket, 'incoming_call')
    calleeSocket.emit('app_state', { foreground: true })
    expect(await again).toBeTruthy()

    callerSocket.close()
    calleeSocket.close()
  })

  it('вызываемый офлайн — звонящий остаётся ждать в комнате', async () => {
    const callerSocket = await connect(caller)
    // Вызываемый не подключён: прекращаем дозвон, но сохраняем комнату ожидания.
    // Ожидание вешаем ДО отправки — ответ приходит в том же обороте событий.
    const answer = waitFor(callerSocket, 'call_waiting')
    callerSocket.emit('call_invite', { toUserId: callee.id })
    expect(await answer).toMatchObject({ reason: 'offline' })
    callerSocket.close()
  })
})

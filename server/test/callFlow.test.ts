import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resetHeavyReadLimits } from '../src/socket/heavyReadRateLimit'
import { isConnected } from '../src/socket/presence'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket } from 'socket.io-client'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

// Сквозной путь доступа к звонку: сокет-приглашение выдаёт грант, по гранту
// выдаётся медиа-токен, отбой грант снимает. Проверяется вся цепочка целиком —
// именно она отделяет участника звонка от постороннего, знающего имя комнаты.

const previous: Record<string, string | undefined> = {}
function setEnv(name: string, value: string) {
  previous[name] = process.env[name]
  process.env[name] = value
}

describe('доступ к звонку от приглашения до отбоя', () => {
  let app: FastifyInstance
  let url: string
  let caller: TestUser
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
      socket.on('connect', () => socket.timeout(5000).emit('call_list', null, (error: Error | null) => error ? reject(error) : resolve(socket)))
      socket.on('connect_error', reject)
    })

  // Ждём конкретное событие или сдаёмся по таймауту — «не пришло» тоже результат.
  const waitFor = (socket: Socket, event: string, ms = 2500): Promise<unknown | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      socket.once(event, (payload: unknown) => {
        clearTimeout(timer)
        resolve(payload ?? {})
      })
    })

  // Ответ сервера на событие с ack; null — ответа не было.
  const emitWithAck = (socket: Socket, event: string, payload: unknown, ms = 2500): Promise<unknown | null> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      socket.emit(event, payload, (result: unknown) => {
        clearTimeout(timer)
        resolve(result ?? {})
      })
    })

  const mediaSession = (user: TestUser, room: string) =>
    app.inject({ method: 'GET', url: `/media/session?room=${encodeURIComponent(room)}`, headers: authHeader(user) })

  // connect() шлёт call_list; ведро на пользователя не должно переезжать между тестами,
  // иначе сокет молча остаётся без supportsPersistentCalls.
  beforeEach(() => resetHeavyReadLimits())

  beforeAll(async () => {
    setEnv('TARNMEDIA_CONTROL_SECRET', 'test-control-secret-not-for-production-use-32+')
    setEnv('TARNMEDIA_JWT_SECRET', 'test-tarnmedia-jwt-secret-long-enough-for-hs256')
    setEnv('TARNMEDIA_PUBLIC_URL', 'ws://127.0.0.1:8088/v1/ws')

    app = await makeApp()
    await app.listen({ port: 0, host: '127.0.0.1' })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

    caller = await registerUser(app)
    friend = await registerUser(app)
    stranger = await registerUser(app)
    await prisma.friendship.create({
      data: { requesterId: caller.id, addresseeId: friend.id, status: 'accepted' },
    })
  })

  afterAll(async () => {
    for (const socket of open) socket.close()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await closeApp(app)
  })

  it('до приглашения комната звонка закрыта для обоих', async () => {
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`
    expect((await mediaSession(caller, room)).statusCode).toBe(403)
    expect((await mediaSession(friend, room)).statusCode).toBe(403)
  })

  it('приглашение открывает комнату обоим участникам и звонит вызываемому', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)

    const incoming = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    expect(await incoming).not.toBeNull()

    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`
    expect((await mediaSession(caller, room)).statusCode).toBe(200)
    expect((await mediaSession(friend, room)).statusCode).toBe(200)

    // Выданный токен привязан к своей комнате и живёт недолго.
    const session = (await mediaSession(caller, room)).json() as { token: string; backend: string }
    expect(session.backend).toBe('tarnmedia')
    expect(session.token.split('.')).toHaveLength(3)

    // Посторонний в комнату не попадает, хотя её имя вычислимо из публичных id.
    expect((await mediaSession(stranger, room)).statusCode).toBe(403)

    const ended = waitFor(friendSocket, 'call_ended')
    callerSocket.emit('call_end', { room })
    await ended

    // Отбой снимает грант — по тому же имени комнаты токен больше не выдаётся.
    expect((await mediaSession(caller, room)).statusCode).toBe(403)
    expect((await mediaSession(friend, room)).statusCode).toBe(403)

    callerSocket.close()
    friendSocket.close()
  })

  // Звонок — это ещё и доступ к медиа-комнате, поэтому «позвонить» кому попало
  // нельзя: иначе любой открывал бы себе комнату с любым пользователем.
  it('позвонить не-другу невозможно: ни звонка, ни доступа к комнате', async () => {
    const callerSocket = await connect(caller)
    const strangerSocket = await connect(stranger)

    const incoming = waitFor(strangerSocket, 'incoming_call', 1500)
    callerSocket.emit('call_invite', { toUserId: stranger.id })
    expect(await incoming).toBeNull()

    const room = `dmcall:${[caller.id, stranger.id].sort().join('_')}`
    expect((await mediaSession(caller, room)).statusCode).toBe(403)
    expect((await mediaSession(stranger, room)).statusCode).toBe(403)

    callerSocket.close()
    strangerSocket.close()
  })

  it('звонок самому себе игнорируется', async () => {
    const callerSocket = await connect(caller)
    const selfCall = waitFor(callerSocket, 'incoming_call', 1500)
    callerSocket.emit('call_invite', { toUserId: caller.id })
    expect(await selfCall).toBeNull()

    expect((await mediaSession(caller, `dmcall:${caller.id}_${caller.id}`)).statusCode).toBe(403)
    callerSocket.close()
  })

  // Собеседник слышал голос ПРОДУБЛИРОВАННЫМ, тихо. Причина была не в звуке: звонок
  // звонит на всех устройствах пользователя, а клиент заходил в медиа-комнату сразу по
  // нажатию «Принять», не дожидаясь сервера. Грант на комнату выдан ПОЛЬЗОВАТЕЛЮ, а
  // participantId уникален на сессию — второе устройство входило в SFU отдельным
  // участником и публиковало тот же голос второй раз, с микрофона подальше.
  it('трубку взяли на одном устройстве — второе перестаёт звонить и в звонок не попадает', async () => {
    const callerSocket = await connect(caller)
    const phone = await connect(friend)
    const laptop = await connect(friend)
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`

    const ringPhone = waitFor(phone, 'incoming_call')
    const ringLaptop = waitFor(laptop, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    // Звонить на обоих — правильно, и это не то, что чинится.
    expect(await ringPhone).not.toBeNull()
    expect(await ringLaptop).not.toBeNull()

    const elsewhere = waitFor(laptop, 'call_answered_elsewhere')
    expect(await emitWithAck(phone, 'call_accept', { toUserId: caller.id, room })).toEqual({ ok: true })
    expect(await elsewhere).toMatchObject({ room })

    // А если второе устройство всё-таки попробует принять — явный отказ. Клиент по
    // нему в медиа-комнату не заходит; молчание сервера трактовалось бы как «можно».
    expect(await emitWithAck(laptop, 'call_accept', { toUserId: caller.id, room }))
      .toEqual({ ok: false, reason: 'no_invite' })

    // Решающая проверка: в комнате звонка ровно ОДИН сокет друга. Видно по рассылке —
    // Выход участника уходит только текущему устройству собеседника.
    const endedOnPhone = waitFor(phone, 'call_participant_left')
    const endedOnLaptop = waitFor(laptop, 'call_participant_left', 1500)
    callerSocket.emit('call_end', { room })
    expect(await endedOnPhone).not.toBeNull()
    expect(await endedOnLaptop).toBeNull()

    callerSocket.close()
    phone.close()
    laptop.close()
  })

  it('обычный приём звонка подтверждается сервером', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`

    const incoming = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    await incoming

    const accepted = waitFor(callerSocket, 'call_accepted')
    expect(await emitWithAck(friendSocket, 'call_accept', { toUserId: caller.id, room })).toEqual({ ok: true })
    expect(await accepted).not.toBeNull()

    callerSocket.emit('call_end', { room })
    callerSocket.close()
    friendSocket.close()
  })

  // Клиент повторяет accept после потерянного ack. Второй вызов не должен
  // выглядеть как «уже принято на другом устройстве»: это тот же сокет.
  it('повторный accept с того же сокета идемпотентен', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`

    const incoming = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    await incoming

    expect(await emitWithAck(friendSocket, 'call_accept', { toUserId: caller.id, room })).toEqual({ ok: true })
    expect(await emitWithAck(friendSocket, 'call_accept', { toUserId: caller.id, room })).toEqual({ ok: true })

    callerSocket.emit('call_end', { room })
    callerSocket.close()
    friendSocket.close()
  })

  it('отклонённый звонок закрывает комнату для обоих', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)

    const incoming = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    await incoming

    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`
    const declined = waitFor(callerSocket, 'call_declined')
    friendSocket.emit('call_decline', { toUserId: caller.id, room })
    expect(await declined).not.toBeNull()

    expect((await mediaSession(friend, room)).statusCode).toBe(403)

    callerSocket.close()
    friendSocket.close()
  })

  // Входящий звонок снимается на клиенте единственным событием call_canceled, а socket.io
  // не досылает события, пропущенные за время разрыва. Без сверки после реконнекта такой
  // потерянный отбой оставлял зацикленный рингтон звенеть до перезагрузки страницы.
  it('call_sync после реконнекта отличает живое приглашение от фантома', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`

    const sync = (socket: Socket): Promise<{ incoming: { room: string; fromUserId: string } | null }> =>
      new Promise((resolve) => socket.emit('call_sync', null, resolve))

    // До звонка сервер честно говорит «на тебе ничего не висит».
    expect((await sync(friendSocket)).incoming).toBeNull()

    const incoming = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    await incoming

    // Пока приглашение живо - клиенту есть что показывать, гасить рингтон нельзя.
    // Карточка звонящего едет вместе с комнатой: по ней клиент восстанавливает
    // потерянный за время разрыва incoming_call, а не только гасит фантом.
    expect(await sync(friendSocket)).toMatchObject({
      incoming: { room, fromUserId: caller.id, from: { id: caller.id, username: caller.username } }
    })
    // Звонящему при этом ничего не «входит»: приглашение висит только на вызываемом.
    expect((await sync(callerSocket)).incoming).toBeNull()

    // Отбой звонящего — даже если call_canceled до клиента не дошёл, сверка вернёт null.
    callerSocket.emit('call_cancel', { toUserId: friend.id, room })
    await waitFor(friendSocket, 'call_canceled')
    expect((await sync(friendSocket)).incoming).toBeNull()

    callerSocket.close()
    friendSocket.close()
  })

  it('повторный звонок при живом приглашении снова звонит, а не пишет пропущенный', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`
    const missedBefore = await prisma.directMessage.count({
      where: { senderId: caller.id, recipientId: friend.id, kind: 'missed_call' },
    })

    const first = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    await first

    const again = waitFor(friendSocket, 'incoming_call')
    const busy = waitFor(callerSocket, 'call_unavailable', 1000)
    callerSocket.emit('call_invite', { toUserId: friend.id })
    expect(await again).not.toBeNull()
    expect(await busy).toBeNull()
    expect(await prisma.directMessage.count({
      where: { senderId: caller.id, recipientId: friend.id, kind: 'missed_call' },
    })).toBe(missedBefore)

    callerSocket.emit('call_cancel', { toUserId: friend.id, room })
    callerSocket.close()
    friendSocket.close()
  })

  // Мигание связи не должно стоить собеседнику звонка: сокет отвалился, клиент
  // переподключается через секунду, а сервер раньше успевал записать «пропущенный»
  // и сказать звонящему «не в сети» без единого гудка.
  it('краткий обрыв собеседника не превращает звонок в мгновенный пропущенный', async () => {
    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)
    friendSocket.close()
    for (let attempt = 0; attempt < 100 && isConnected(friend.id); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(isConnected(friend.id)).toBe(false)

    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`
    const missedCount = () => prisma.directMessage.count({
      where: { senderId: caller.id, recipientId: friend.id, kind: 'missed_call' },
    })
    const missedBefore = await missedCount()

    const ringing = waitFor(callerSocket, 'call_ringing', 1500)
    callerSocket.emit('call_invite', { toUserId: friend.id })
    expect(await ringing).not.toBeNull()
    // Пока идёт окно переподключения, «пропущенного» ещё нет.
    expect(await missedCount()).toBe(missedBefore)

    // Клиент вернулся: отложенное приглашение досылается сразу при подключении.
    const returned = ioClient(url, {
      auth: { token: friend.token }, transports: ['websocket'], reconnection: false, timeout: 5000,
    })
    open.push(returned)
    const incoming = waitFor(returned, 'incoming_call', 3000)
    await new Promise<void>((resolve, reject) => {
      returned.on('connect', () => resolve())
      returned.on('connect_error', reject)
    })
    expect(await incoming).not.toBeNull()

    callerSocket.emit('call_cancel', { toUserId: friend.id, room })
    callerSocket.close()
    returned.close()
  })

  // Микрофон один: уйдя из звонка в голосовую комнату сообщества, в звонке остаться
  // нельзя. Раньше сервер этого не знал — собеседник висел в опустевшей комнате, а
  // ушедший числился занятым и не принимал новых звонков.
  it('вход в голосовую комнату выводит только нас, собеседник может ждать возвращения', async () => {
    const server = await prisma.server.create({ data: { name: `call_voice_${Date.now()}`, ownerId: caller.id } })
    await prisma.membership.create({ data: { userId: caller.id, serverId: server.id, role: 'member' } })
    const channel = await prisma.channel.create({
      data: { name: 'Голосовая', type: 'voice', serverId: server.id },
    })

    const callerSocket = await connect(caller)
    const friendSocket = await connect(friend)
    const room = `dmcall:${[caller.id, friend.id].sort().join('_')}`

    const incoming = waitFor(friendSocket, 'incoming_call')
    callerSocket.emit('call_invite', { toUserId: friend.id })
    await incoming
    friendSocket.emit('call_accept', { toUserId: caller.id, room })
    await waitFor(callerSocket, 'call_accepted')
    expect((await mediaSession(caller, room)).statusCode).toBe(200)

    // Уходим в голосовую комнату — собеседнику приходит выход участника.
    const ended = waitFor(friendSocket, 'call_participant_left')
    const joined: Promise<unknown> = new Promise((resolve) =>
      callerSocket.emit('voice_join', channel.id, resolve)
    )
    expect(await joined).toEqual({ ok: true })
    expect(await ended).not.toBeNull()

    // Грант снят у ушедшего, оставшийся продолжает звонок.
    expect((await mediaSession(caller, room)).statusCode).toBe(403)
    expect((await mediaSession(friend, room)).statusCode).toBe(200)

    // Можно вернуться без повторного вызова; голосовая комната при этом освобождается.
    expect(await emitWithAck(callerSocket, 'call_join', { room })).toMatchObject({ ok: true, room })
    expect((await mediaSession(caller, room)).statusCode).toBe(200)

    callerSocket.close()
    friendSocket.close()
  })
})

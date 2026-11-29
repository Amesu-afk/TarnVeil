import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'
import { sendDueEventReminders } from '../src/lib/eventReminders'

const notifications = vi.hoisted(() => ({ emitToUser: vi.fn(), sendPushToUser: vi.fn() }))
vi.mock('../src/lib/realtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/realtime')>()
  return { ...actual, emitToUser: notifications.emitToUser }
})
vi.mock('../src/lib/push', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/push')>()
  return { ...actual, sendPushToUser: notifications.sendPushToUser }
})

// Планировщик напоминаний: за 15 минут до начала события уведомление уходит тем, кто
// отметился «пойду», и организатору — ровно один раз.

describe('напоминания о событиях', () => {
  let app: FastifyInstance
  let organizer: TestUser
  let going: TestUser
  let declined: TestUser
  let kicked: TestUser
  let serverBanned: TestUser
  let left: TestUser
  let globallyBanned: TestUser
  let serverId: string

  const createEvent = async (startInMinutes: number) => {
    const event = await prisma.event.create({
      data: {
        serverId,
        title: `Созвон через ${startInMinutes} мин`,
        startAt: new Date(Date.now() + startInMinutes * 60_000),
        organizerId: organizer.id
      },
      select: { id: true }
    })
    await prisma.eventRsvp.createMany({
      data: [
        { eventId: event.id, userId: going.id, status: 'going' },
        { eventId: event.id, userId: declined.id, status: 'declined' }
      ]
    })
    return event.id
  }

  beforeAll(async () => {
    app = await makeApp()
    organizer = await registerUser(app)
    going = await registerUser(app)
    declined = await registerUser(app)
    const createUser = async (prefix: string) => {
      const username = `${prefix}-${randomUUID().slice(0, 8)}`
      return prisma.user.create({
        data: { username, usernameLower: username.toLowerCase(), passwordHash: 'not-used' }
      })
    }
    kicked = await createUser('reminder-kicked')
    serverBanned = await createUser('reminder-server-banned')
    left = await createUser('reminder-left')
    globallyBanned = await createUser('reminder-global-banned')

    const server = await prisma.server.create({
      data: {
        name: 'Сообщество с событиями',
        ownerId: organizer.id,
        memberships: {
          create: [
            { userId: organizer.id, role: 'owner' },
            { userId: going.id, role: 'member' },
            { userId: declined.id, role: 'member' },
            // Бан в реальном API удаляет membership; оставляем его здесь,
            // чтобы отдельно проверить фильтр активного server ban.
            { userId: serverBanned.id, role: 'member' },
            { userId: globallyBanned.id, role: 'member' }
          ]
        }
      },
      select: { id: true }
    })
    serverId = server.id
    await prisma.punishment.createMany({
      data: [
        { serverId, userId: kicked.id, moderatorId: organizer.id, type: 'kick' },
        { serverId, userId: serverBanned.id, moderatorId: organizer.id, type: 'ban' }
      ]
    })
    await prisma.user.update({
      where: { id: globallyBanned.id },
      data: { bannedAt: new Date(), bannedUntil: null }
    })
  })

  beforeEach(() => {
    notifications.emitToUser.mockClear()
    notifications.sendPushToUser.mockReset()
    notifications.sendPushToUser.mockResolvedValue(undefined)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('отмечает как напомненное только событие в ближайшие 15 минут', async () => {
    const soon = await createEvent(10)
    const later = await createEvent(120)

    const sent = await sendDueEventReminders()
    expect(sent).toBeGreaterThanOrEqual(1)

    expect((await prisma.event.findUnique({ where: { id: soon } }))!.remindedAt).not.toBeNull()
    expect((await prisma.event.findUnique({ where: { id: later } }))!.remindedAt).toBeNull()
  })

  it('второй проход не шлёт напоминание повторно', async () => {
    await createEvent(5)
    expect(await sendDueEventReminders()).toBe(1)
    expect(await sendDueEventReminders()).toBe(0)
  })

  it('фильтрует кик, server ban, выход и global ban среди going RSVP', async () => {
    const event = await prisma.event.create({
      data: {
        serverId,
        title: 'Напоминание только действующим участникам',
        startAt: new Date(Date.now() + 10 * 60_000),
        organizerId: organizer.id,
        rsvps: {
          create: [going, kicked, serverBanned, left, globallyBanned].map((user) => ({
            userId: user.id,
            status: 'going'
          }))
        }
      },
      select: { id: true }
    })

    expect(await sendDueEventReminders()).toBeGreaterThanOrEqual(1)
    const socketRecipients = notifications.emitToUser.mock.calls
      .filter(([, eventName, payload]) => eventName === 'event_reminder'
        && (payload as { eventId?: string }).eventId === event.id)
      .map(([userId]) => userId)
    const pushRecipients = notifications.sendPushToUser.mock.calls
      .filter(([, payload, category]) => category === 'event'
        && (payload as { data?: { eventId?: string } }).data?.eventId === event.id)
      .map(([userId]) => userId)

    expect(new Set(socketRecipients)).toEqual(new Set([organizer.id, going.id]))
    expect(new Set(pushRecipients)).toEqual(new Set([organizer.id, going.id]))
  })

  it('после claim с отсутствием допустимых получателей просто отмечает событие напомненным', async () => {
    const event = await prisma.event.create({
      data: {
        serverId,
        title: 'Напоминание без получателей',
        startAt: new Date(Date.now() + 10 * 60_000),
        organizerId: globallyBanned.id
      },
      select: { id: true }
    })

    expect(await sendDueEventReminders()).toBeGreaterThanOrEqual(1)
    expect((await prisma.event.findUnique({ where: { id: event.id } }))!.remindedAt).not.toBeNull()
    const socketRecipients = notifications.emitToUser.mock.calls
      .filter(([, eventName, payload]) => eventName === 'event_reminder'
        && (payload as { eventId?: string }).eventId === event.id)
    const pushRecipients = notifications.sendPushToUser.mock.calls
      .filter(([, payload, category]) => category === 'event'
        && (payload as { data?: { eventId?: string } }).data?.eventId === event.id)
    expect(socketRecipients).toHaveLength(0)
    expect(pushRecipients).toHaveLength(0)
  })

  // Событие, которое уже началось, напоминать поздно — иначе после простоя сервера
  // прилетела бы пачка уведомлений о давно прошедших встречах.
  it('пропускает уже начавшееся событие', async () => {
    const past = await createEvent(-30)
    await sendDueEventReminders()
    expect((await prisma.event.findUnique({ where: { id: past } }))!.remindedAt).toBeNull()
  })
})

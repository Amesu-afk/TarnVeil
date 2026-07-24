import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'
import { sendDueEventReminders } from '../src/lib/eventReminders'

// Планировщик напоминаний: за 15 минут до начала события уведомление уходит тем, кто
// отметился «пойду», и организатору — ровно один раз.

describe('напоминания о событиях', () => {
  let app: FastifyInstance
  let organizer: TestUser
  let going: TestUser
  let declined: TestUser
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

    const server = await prisma.server.create({
      data: {
        name: 'Сообщество с событиями',
        ownerId: organizer.id,
        memberships: {
          create: [
            { userId: organizer.id, role: 'owner' },
            { userId: going.id, role: 'member' },
            { userId: declined.id, role: 'member' }
          ]
        }
      },
      select: { id: true }
    })
    serverId = server.id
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

  // Событие, которое уже началось, напоминать поздно — иначе после простоя сервера
  // прилетела бы пачка уведомлений о давно прошедших встречах.
  it('пропускает уже начавшееся событие', async () => {
    const past = await createEvent(-30)
    await sendDueEventReminders()
    expect((await prisma.event.findUnique({ where: { id: past } }))!.remindedAt).toBeNull()
  })
})

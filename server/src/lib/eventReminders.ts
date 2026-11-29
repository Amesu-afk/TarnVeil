import { prisma } from './prisma'
import { emitToUser } from './realtime'
import { sendPushToUser } from './push'

// Напоминание о событии сообщества: за 15 минут до начала участники, отметившиеся
// «пойду», и организатор получают уведомление в приложение и push.

const REMIND_BEFORE_MS = 15 * 60 * 1000
const TICK_MS = 60 * 1000

// Один проход планировщика. Вынесен отдельно от интервала, чтобы тест мог вызвать
// его напрямую, не дожидаясь таймера.
export async function sendDueEventReminders(now = new Date()): Promise<number> {
  const due = await prisma.event.findMany({
    where: {
      remindedAt: null,
      startAt: { gt: now, lte: new Date(now.getTime() + REMIND_BEFORE_MS) }
    },
    select: {
      id: true,
      serverId: true,
      channelId: true,
      title: true,
      startAt: true,
      organizerId: true,
      server: { select: { name: true } },
      rsvps: { where: { status: 'going' }, select: { userId: true } }
    }
  })

  let sent = 0
  for (const event of due) {
    // Защёлка в БД: помечаем ДО рассылки и только если никто не опередил. Иначе второй
    // тик (или второй процесс) прислал бы то же напоминание ещё раз.
    const claimed = await prisma.event.updateMany({
      where: { id: event.id, remindedAt: null },
      data: { remindedAt: now }
    })
    if (claimed.count === 0) continue

    // Организатор получает напоминание, даже если не отмечался в RSVP, но только
    // пока он сам является текущим участником сервера.
    const candidates = new Set<string>([event.organizerId, ...event.rsvps.map((r) => r.userId)])
    const recipients = new Set<string>()
    if (candidates.size > 0) {
      const candidateIds = [...candidates]
      const [memberships, serverBans] = await Promise.all([
        prisma.membership.findMany({
          where: {
            serverId: event.serverId,
            userId: { in: candidateIds },
            user: {
              OR: [
                { bannedAt: null },
                { bannedUntil: { lte: now } }
              ]
            }
          },
          select: { userId: true }
        }),
        prisma.punishment.findMany({
          where: {
            serverId: event.serverId,
            userId: { in: candidateIds },
            type: 'ban',
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
          },
          select: { userId: true }
        })
      ])
      const currentMemberIds = new Set(memberships.map((m) => m.userId))
      const serverBannedIds = new Set(serverBans.map((b) => b.userId))
      for (const userId of candidates) {
        if (currentMemberIds.has(userId) && !serverBannedIds.has(userId)) recipients.add(userId)
      }
    }

    const minutes = Math.max(1, Math.round((event.startAt.getTime() - now.getTime()) / 60000))
    for (const userId of recipients) {
      emitToUser(userId, 'event_reminder', {
        eventId: event.id,
        serverId: event.serverId,
        serverName: event.server.name,
        channelId: event.channelId,
        title: event.title,
        startAt: event.startAt.toISOString()
      })
      sendPushToUser(
        userId,
        {
          title: `Скоро: ${event.title}`,
          body: `Начало через ${minutes} мин · ${event.server.name}`,
          data: { type: 'event', serverId: event.serverId, eventId: event.id }
        },
        'event'
      ).catch(() => {})
    }
    sent++
  }
  return sent
}

export function startEventReminders(): void {
  const timer = setInterval(() => {
    sendDueEventReminders().catch((e) => console.error('event reminders:', e))
  }, TICK_MS)
  timer.unref()
}

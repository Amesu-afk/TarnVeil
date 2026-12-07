import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'

// Журнальные таблицы не должны расти вечно. Оповещения безопасности нужны
// в колокольчике недавние; полгода хватает и пользователю, и разбору инцидента.
const SECURITY_ALERT_TTL_MS = 180 * 24 * 60 * 60 * 1000
// Брошенные гостевые входы: 90 дней подтверждено владельцем. Удаляем ТОЛЬКО
// полностью пустые аккаунты — любая связь с контентом или сессией означает,
// что гость ещё чей-то, и трогать его нельзя.
const GUEST_TTL_MS = 90 * 24 * 60 * 60 * 1000
const GUEST_MAX_PER_SWEEP = 500
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

function abandonedGuestWhere(cutoff: Date): Prisma.UserWhereInput {
  return {
    isGuest: true,
    createdAt: { lt: cutoff },
    sessions: { none: {} },
    ownedServers: { none: {} },
    memberships: { none: {} },
    messages: { none: {} },
    favorites: { none: {} },
    retiredKeys: { none: {} },
    keyWrappers: { none: {} },
    friendRequestsSent: { none: {} },
    friendRequestsReceived: { none: {} },
    dmSent: { none: {} },
    dmReceived: { none: {} },
    dmReactions: { none: {} },
    ownedGroupDms: { none: {} },
    groupDmMemberships: { none: {} },
    groupDmMessages: { none: {} },
    groupDmReactions: { none: {} },
    readStates: { none: {} },
    nicknamesSet: { none: {} },
    nicknamesGot: { none: {} },
    pushTokens: { none: {} },
    webPushSubs: { none: {} },
    discussions: { none: {} },
    forumPosts: { none: {} },
    webhookBots: { none: {} },
    reactions: { none: {} },
    events: { none: {} },
    eventRsvps: { none: {} },
    blocksMade: { none: {} },
    blocksGot: { none: {} },
    reportsMade: { none: {} },
    securityAlerts: { none: {} },
    secretKeyBackup: { is: null }
  }
}

async function sweepGuests(): Promise<number> {
  const where = abandonedGuestWhere(new Date(Date.now() - GUEST_TTL_MS))
  const ids = (await prisma.user.findMany({ where, select: { id: true }, take: GUEST_MAX_PER_SWEEP }))
    .map((row) => row.id)
  if (ids.length === 0) return 0
  // Повторная проверка тех же условий: между выборкой и удалением гость мог
  // войти и начать переписку.
  const result = await prisma.user.deleteMany({ where: { ...where, id: { in: ids } } })
  return result.count
}

async function sweepOnce(): Promise<void> {
  const [alerts, guests] = await Promise.all([
    prisma.securityAlert.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - SECURITY_ALERT_TTL_MS) } }
    }),
    sweepGuests()
  ])
  if (alerts.count > 0 || guests > 0) {
    console.log(`🧹 retention: оповещений ${alerts.count}, пустых гостей ${guests}`)
  }
}

// Запускается только реальным процессом (index.ts), не в каждом buildApp() теста.
export function startRetentionSweep(): void {
  const run = () => {
    sweepOnce().catch((error) => console.error('retention:', error))
  }
  // Первый прогон вскоре после старта: у часто перезапускаемого процесса
  // суточный интервал иначе не наступал бы никогда.
  const initial = setTimeout(run, 60_000)
  initial.unref()
  const timer = setInterval(run, SWEEP_INTERVAL_MS)
  timer.unref()
}

import { prisma } from './prisma'

// Журнальные таблицы не должны расти вечно. Оповещения безопасности нужны
// в колокольчике недавние; полгода хватает и пользователю, и разбору инцидента.
const SECURITY_ALERT_TTL_MS = 180 * 24 * 60 * 60 * 1000
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

async function sweepOnce(): Promise<void> {
  await prisma.securityAlert.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - SECURITY_ALERT_TTL_MS) } }
  })
}

// Запускается только реальным процессом (index.ts), не в каждом buildApp() теста.
export function startRetentionSweep(): void {
  const timer = setInterval(() => {
    sweepOnce().catch((error) => console.error('retention:', error))
  }, SWEEP_INTERVAL_MS)
  timer.unref()
}

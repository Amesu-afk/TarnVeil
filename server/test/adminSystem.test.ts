import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { authHeader, closeApp, makeApp, prisma, registerUser, type TestUser } from './helpers'

interface SystemBody {
  cpu: { percent: number; cores: number; load1: number; load5: number; load15: number }
  memory: { total: number; available: number; used: number }
  disk: { total: number; free: number; used: number } | null
  storage: { dbBytes: number | null; uploadsBytes: number | null; uploadsFiles: number | null }
  process: { rss: number; heapUsed: number; uptimeSec: number; node: string }
  host: { uptimeSec: number; platform: string; arch: string; hostname: string }
  online: { foreground: number; connected: number; sockets: number }
}

describe('показатели сервера для дашборда (/admin/system)', () => {
  let app: FastifyInstance
  let admin: TestUser
  let user: TestUser

  beforeAll(async () => {
    app = await makeApp()
    // 'test-admin' — фиксированный логин из ADMIN_USERS в vitest.config.ts (как в reports.test.ts);
    // test.db между запусками не сбрасывается, поэтому сначала чистим возможный дубль.
    await prisma.user.deleteMany({ where: { username: 'test-admin' } })
    admin = await registerUser(app, { username: 'test-admin' })
    user = await registerUser(app)
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('обычному пользователю — 403', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/system', headers: authHeader(user) })
    expect(res.statusCode).toBe(403)
  })

  it('админу отдаёт вменяемые метрики машины и процесса', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/system', headers: authHeader(admin) })
    expect(res.statusCode).toBe(200)
    const body = res.json() as SystemBody

    expect(body.cpu.cores).toBeGreaterThan(0)
    expect(body.cpu.percent).toBeGreaterThanOrEqual(0)
    expect(body.cpu.percent).toBeLessThanOrEqual(100)

    expect(body.memory.total).toBeGreaterThan(0)
    expect(body.memory.available).toBeGreaterThan(0)
    expect(body.memory.used).toBeGreaterThanOrEqual(0)
    expect(body.memory.used).toBeLessThanOrEqual(body.memory.total)

    expect(body.process.rss).toBeGreaterThan(0)
    expect(body.process.uptimeSec).toBeGreaterThanOrEqual(0)
    expect(body.process.node).toMatch(/^v\d+/)
    expect(body.host.uptimeSec).toBeGreaterThan(0)

    // HTTP-inject не открывает сокетов — все счётчики онлайна по нулям.
    expect(body.online).toEqual({ foreground: 0, connected: 0, sockets: 0 })

    // Тестовая БД — файл SQLite: размер должен определиться и быть ненулевым.
    expect(body.storage.dbBytes).not.toBeNull()
    expect(body.storage.dbBytes!).toBeGreaterThan(0)

    // Диск может быть null только там, где statfs недоступен; если есть — числа согласованы.
    if (body.disk) {
      expect(body.disk.total).toBeGreaterThan(0)
      expect(body.disk.used).toBeGreaterThanOrEqual(0)
      expect(body.disk.used).toBeLessThanOrEqual(body.disk.total)
    }
  })
})

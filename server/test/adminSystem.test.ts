import { promises as fsp } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { backupsStatus } from '../src/routes/admin'
import { authHeader, closeApp, makeApp, prisma, promoteToGlobalAdmin, registerUser, type TestUser } from './helpers'

interface SystemBody {
  cpu: { percent: number; cores: number; load1: number; load5: number; load15: number }
  memory: { total: number; available: number; used: number }
  disk: { total: number; free: number; used: number } | null
  storage: { dbBytes: number | null; uploadsBytes: number | null; uploadsFiles: number | null }
  backups: {
    db: { at: string; bytes: number } | null
    files: { at: string; bytes: number } | null
    count: number
    totalBytes: number
  } | null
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
    // Фиксированное имя упрощает очистку общей тестовой БД между прогонами.
    await prisma.user.deleteMany({ where: { username: 'test-admin' } })
    admin = await registerUser(app, { username: 'test-admin' })
    await promoteToGlobalAdmin(admin)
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

    // Размер БД должен определиться и быть ненулевым (на PG — pg_database_size).
    expect(body.storage.dbBytes).not.toBeNull()
    expect(body.storage.dbBytes!).toBeGreaterThan(0)

    // Папка бэкапов живёт только на сервере: локально ждём null, но если она есть —
    // структура должна быть согласованной.
    if (body.backups) {
      expect(body.backups.count).toBeGreaterThanOrEqual(0)
      expect(body.backups.totalBytes).toBeGreaterThanOrEqual(0)
    }

    // Диск может быть null только там, где statfs недоступен; если есть — числа согласованы.
    if (body.disk) {
      expect(body.disk.total).toBeGreaterThan(0)
      expect(body.disk.used).toBeGreaterThanOrEqual(0)
      expect(body.disk.used).toBeLessThanOrEqual(body.disk.total)
    }
  })

  // Дашборд опрашивает роут раз в пару секунд, поэтому повторный запрос обязан
  // отвечать сразу: CPU считается по дельте к прошлому снимку тиков (без пробы в
  // 250 мс), а дисковые показатели берутся из кеша.
  it('повторный запрос отвечает без пробы в 250 мс и остаётся осмысленным', async () => {
    await app.inject({ method: 'GET', url: '/admin/system', headers: authHeader(admin) })
    // Снимку тиков надо «повзрослеть» до минимального окна, иначе роут честно
    // возьмёт короткую пробу — это и есть запасной путь.
    await new Promise((resolve) => setTimeout(resolve, 600))

    const t0 = Date.now()
    const res = await app.inject({ method: 'GET', url: '/admin/system', headers: authHeader(admin) })
    const ms = Date.now() - t0
    expect(res.statusCode).toBe(200)
    expect(ms).toBeLessThan(200)

    const body = res.json() as SystemBody
    expect(body.cpu.percent).toBeGreaterThanOrEqual(0)
    expect(body.cpu.percent).toBeLessThanOrEqual(100)
    expect(body.storage.dbBytes).not.toBeNull()
  })
})

describe('свежесть бэкапов (backupsStatus)', () => {
  let dir: string

  beforeAll(async () => {
    dir = await fsp.mkdtemp(join(tmpdir(), 'tarnveil-backups-'))
    // Два дампа и два архива разного возраста + посторонние файлы, которые считать нельзя.
    await fsp.writeFile(join(dir, 'db.dump.20260101_040000'), 'x'.repeat(100))
    await fsp.writeFile(join(dir, 'db.dump.20260102_040000'), 'x'.repeat(200))
    await fsp.writeFile(join(dir, 'files.20260101_040000.tar.gz'), 'x'.repeat(300))
    await fsp.writeFile(join(dir, 'files.20260102_040000.tar.gz'), 'x'.repeat(400))
    await fsp.writeFile(join(dir, 'backup.log'), 'backup ok')
    await fsp.mkdir(join(dir, 'migrations-sqlite-archive'))

    // mtime, а не имя, решает, какой снимок свежий — задаём его явно.
    await fsp.utimes(join(dir, 'db.dump.20260101_040000'), new Date('2026-01-01T04:00:00Z'), new Date('2026-01-01T04:00:00Z'))
    await fsp.utimes(join(dir, 'db.dump.20260102_040000'), new Date('2026-01-02T04:00:00Z'), new Date('2026-01-02T04:00:00Z'))
    await fsp.utimes(join(dir, 'files.20260101_040000.tar.gz'), new Date('2026-01-01T04:00:00Z'), new Date('2026-01-01T04:00:00Z'))
    await fsp.utimes(join(dir, 'files.20260102_040000.tar.gz'), new Date('2026-01-02T04:00:00Z'), new Date('2026-01-02T04:00:00Z'))
  })

  afterAll(async () => {
    await fsp.rm(dir, { recursive: true, force: true })
  })

  it('берёт самые свежие дамп и архив, считает только бэкапы', async () => {
    const status = await backupsStatus(dir)
    expect(status).not.toBeNull()
    expect(status!.db?.bytes).toBe(200)
    expect(status!.files?.bytes).toBe(400)
    expect(Date.parse(status!.db!.at)).toBe(Date.parse('2026-01-02T04:00:00Z'))
    // backup.log и папка архива в счёт не идут — только 4 файла бэкапов.
    expect(status!.count).toBe(4)
    expect(status!.totalBytes).toBe(1000)
  })

  it('нет папки — null, а не падение', async () => {
    expect(await backupsStatus(join(dir, 'нет-такой'))).toBeNull()
  })
})

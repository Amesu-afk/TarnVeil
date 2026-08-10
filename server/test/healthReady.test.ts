import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { closeApp, makeApp, prisma } from './helpers'

// Смысл /health/ready — отличать «процесс жив» от «сервис работает». Обычный /health
// отвечает 200, пока жив Node: если ляжет Postgres, внешний монитор так и останется
// зелёным, а приложение будет полностью нерабочим. Здесь проверяется именно это
// различие, потому что ради него эндпоинт и заведён.

describe('готовность сервиса к работе', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // Результат кэшируется на 5 секунд (эндпоинт открытый, дёргать базу в цикле нельзя),
  // поэтому между проверками с разным исходом ждём протухания кэша.
  const waitCache = () => new Promise((r) => setTimeout(r, 5_100))

  it('на живой базе отвечает 200 и говорит, что готов', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/ready' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ ready: true, checks: { db: 'ok' } })
  })

  it('обычный /health остаётся прежним — на него опирается смоук-тест деплоя', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok', service: 'tarnveil-server' })
  })

  it('при недоступной базе отдаёт 503, а не бодрое «ok»', async () => {
    await waitCache()
    vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('соединение с базой потеряно'))

    const res = await app.inject({ method: 'GET', url: '/health/ready' })

    expect(res.statusCode).toBe(503)
    expect(res.json()).toMatchObject({ ready: false, checks: { db: 'fail' } })

    // А «жив ли процесс» при этом по-прежнему 200 — в этом и разница между проверками.
    const liveness = await app.inject({ method: 'GET', url: '/health' })
    expect(liveness.statusCode).toBe(200)
  })

  it('не выдаёт наружу подробностей сбоя', async () => {
    await waitCache()
    vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('password authentication failed for user tarnveil'))

    const res = await app.inject({ method: 'GET', url: '/health/ready' })

    expect(res.statusCode).toBe(503)
    // Эндпоинт открыт всему интернету: состояние проверок сообщаем, текст ошибки — нет.
    expect(res.body).not.toContain('password')
    expect(res.body).not.toContain('tarnveil')
  })
})

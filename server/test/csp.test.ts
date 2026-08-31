import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { closeApp, makeApp } from './helpers'
import { cspDirectives } from '../src/lib/csp'

describe('Content-Security-Policy', () => {
  let app: FastifyInstance

  beforeAll(async () => {
    app = await makeApp()
  })

  afterAll(async () => {
    await closeApp(app)
  })

  it('уходит в режиме отчёта, пока политику не обкатали на проде', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    // Боевой заголовок включается CSP_REPORT_ONLY=false и только осознанно: пока он
    // report-only, ошибка в политике не роняет звонки, а лишь пишет в консоль.
    expect(res.headers['content-security-policy-report-only']).toBeTruthy()
    expect(res.headers['content-security-policy']).toBeUndefined()
  })

  it('запрещает чужие скрипты — ради этого CSP и заводится', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    const policy = String(res.headers['content-security-policy-report-only'])
    // Токен, при котором внедрённый скрипт может утащить токен из localStorage и
    // ключи E2EE куда угодно. Его тут быть не должно ни при каких правках.
    expect(policy).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(policy).toMatch(/script-src [^;]*'self'/)
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
  })

  it('оставляет то, без чего приложение не работает', async () => {
    const d = cspDirectives()
    // Проверено вживую на собранном клиенте: шумодав компилирует wasm и грузит
    // AudioWorklet из blob:, вложения E2EE открываются как blob:, сокеты — по ws/wss.
    expect(d.scriptSrc).toContain("'wasm-unsafe-eval'")
    expect(d.scriptSrc).toContain('blob:')
    expect(d.workerSrc).toContain('blob:')
    expect(d.connectSrc).toContain('wss:')
    // Инлайновые стили расставляются через style.cssText (распад сообщения, звонок).
    expect(d.styleSrc).toContain("'unsafe-inline'")
  })
})

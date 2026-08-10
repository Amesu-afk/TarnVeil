// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Уведомления браузера выключены намеренно (см. lib/webPush). Здесь проверяется уборка:
// у тех, кто успел подписаться, подписка должна СНИМАТЬСЯ. Иначе сервер продолжал бы
// слать им системные плашки, которых они больше не просили и выключить уже не могут —
// тумблера в настройках нет.

const api = vi.hoisted(() => ({ unsubscribeWebPush: vi.fn() }))
vi.mock('./api', () => ({ api }))
vi.mock('../platform/platform', () => ({ IS_DESKTOP: false }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }))

const subscription = {
  endpoint: 'https://push.example.com/sub/1',
  unsubscribe: vi.fn().mockResolvedValue(true),
}

function setupBrowser(existing: typeof subscription | null) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: vi.fn().mockResolvedValue({ pushManager: { getSubscription: async () => existing } }) },
  })
  vi.stubGlobal('PushManager', function PushManager() {})
}

async function load() {
  return import('./webPush')
}

describe('уборка уведомлений браузера', () => {
  beforeEach(() => {
    vi.resetModules()
    api.unsubscribeWebPush.mockReset().mockResolvedValue({ ok: true })
    subscription.unsubscribe.mockClear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('старая подписка снимается и на сервере, и в браузере', async () => {
    setupBrowser(subscription)
    const { cleanupWebPush } = await load()

    await cleanupWebPush('token')
    expect(api.unsubscribeWebPush).toHaveBeenCalledWith(subscription.endpoint, 'token')
    expect(subscription.unsubscribe).toHaveBeenCalled()
  })

  it('без подписки уборка ничего не делает', async () => {
    setupBrowser(null)
    const { cleanupWebPush } = await load()

    await cleanupWebPush('token')
    expect(api.unsubscribeWebPush).not.toHaveBeenCalled()
  })

  it('ошибка сервера не мешает входу', async () => {
    setupBrowser(subscription)
    api.unsubscribeWebPush.mockRejectedValue(new Error('нет сети'))
    const { cleanupWebPush } = await load()

    await expect(cleanupWebPush('token')).resolves.toBeUndefined()
  })

  it('подписаться больше нечем: функции включения нет', async () => {
    setupBrowser(null)
    const module = await load()
    // Тумблер убран из настроек, и точка входа тоже — чтобы её не вернули случайно
    expect('enableWebPush' in module).toBe(false)
  })
})

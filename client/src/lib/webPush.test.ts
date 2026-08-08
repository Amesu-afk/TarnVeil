// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Web Push в браузере: состояния тумблера и — главное — что мы НЕ спрашиваем разрешение
// зря. Отказ браузер запоминает намертво, после него включить уведомления можно только
// через настройки сайта, поэтому просить их, когда подписаться всё равно не на что
// (сервер без ключей VAPID), — необратимая ошибка.

const api = vi.hoisted(() => ({
  webPushKey: vi.fn(),
  subscribeWebPush: vi.fn(),
  unsubscribeWebPush: vi.fn(),
}))
vi.mock('./api', () => ({ api }))
vi.mock('./platform', () => ({ IS_DESKTOP: false }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }))

// Ключ VAPID — base64url, ровно как его отдаёт сервер
const KEY = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYSHBEIkryYaqIhLW4'

const subscription = {
  endpoint: 'https://push.example.com/sub/1',
  toJSON: () => ({ keys: { p256dh: 'p256dh-value', auth: 'auth-value' } }),
  unsubscribe: vi.fn().mockResolvedValue(true),
}

let pushManager: { getSubscription: ReturnType<typeof vi.fn>; subscribe: ReturnType<typeof vi.fn> }

function setupBrowser(permission: NotificationPermission, existing: typeof subscription | null) {
  pushManager = {
    getSubscription: vi.fn().mockResolvedValue(existing),
    subscribe: vi.fn().mockResolvedValue(subscription),
  }
  const registration = { pushManager }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve(registration),
      getRegistration: vi.fn().mockResolvedValue(registration),
    },
  })
  const requestPermission = vi.fn().mockResolvedValue('granted')
  vi.stubGlobal('Notification', { permission, requestPermission })
  vi.stubGlobal('PushManager', function PushManager() {})
  return { requestPermission }
}

async function load() {
  return import('./webPush')
}

describe('уведомления браузера (Web Push)', () => {
  beforeEach(() => {
    vi.resetModules()
    api.webPushKey.mockReset().mockResolvedValue({ key: KEY })
    api.subscribeWebPush.mockReset().mockResolvedValue({ ok: true })
    api.unsubscribeWebPush.mockReset().mockResolvedValue({ ok: true })
    subscription.unsubscribe.mockClear()
  })

  afterEach(() => vi.unstubAllGlobals())

  it('без подписки состояние — «выключено»', async () => {
    setupBrowser('default', null)
    const { webPushState } = await load()
    expect(await webPushState()).toBe('off')
  })

  it('с подпиской состояние — «включено»', async () => {
    setupBrowser('granted', subscription)
    const { webPushState } = await load()
    expect(await webPushState()).toBe('on')
  })

  it('запрет в браузере виден отдельным состоянием, а не просто «выключено»', async () => {
    setupBrowser('denied', null)
    const { webPushState } = await load()
    // Разница принципиальна: «выключено» чинится тумблером, «запрещено» — только
    // настройками сайта, и человеку об этом надо сказать.
    expect(await webPushState()).toBe('denied')
  })

  it('без ключей на сервере разрешение НЕ спрашиваем', async () => {
    const { requestPermission } = setupBrowser('default', null)
    api.webPushKey.mockResolvedValue({ key: null })
    const { enableWebPush } = await load()

    expect(await enableWebPush('token')).toBe('unavailable')
    expect(requestPermission).not.toHaveBeenCalled()
    expect(pushManager.subscribe).not.toHaveBeenCalled()
  })

  it('включение подписывает браузер и отправляет подписку на сервер', async () => {
    setupBrowser('default', null)
    const { enableWebPush } = await load()

    expect(await enableWebPush('token')).toBe('on')
    expect(pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true })
    )
    expect(api.subscribeWebPush).toHaveBeenCalledWith(
      { endpoint: subscription.endpoint, keys: { p256dh: 'p256dh-value', auth: 'auth-value' } },
      'token'
    )
  })

  it('уже разрешённые уведомления не спрашивают разрешение второй раз', async () => {
    const { requestPermission } = setupBrowser('granted', null)
    const { enableWebPush } = await load()

    await enableWebPush('token')
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('выключение снимает подписку и в браузере, и на сервере', async () => {
    setupBrowser('granted', subscription)
    const { disableWebPush } = await load()

    await disableWebPush('token')
    expect(api.unsubscribeWebPush).toHaveBeenCalledWith(subscription.endpoint, 'token')
    expect(subscription.unsubscribe).toHaveBeenCalled()
  })

  it('вход в аккаунт перепривязывает уже существующую подписку', async () => {
    setupBrowser('granted', subscription)
    const { syncWebPush } = await load()

    await syncWebPush('token-другого-аккаунта')
    // Иначе уведомления этого браузера продолжали бы уходить прежнему владельцу
    expect(api.subscribeWebPush).toHaveBeenCalledWith(expect.anything(), 'token-другого-аккаунта')
  })

  it('без разрешения синхронизация молчит и сервер не трогает', async () => {
    setupBrowser('default', subscription)
    const { syncWebPush } = await load()

    await syncWebPush('token')
    expect(api.subscribeWebPush).not.toHaveBeenCalled()
  })

  it('выход из аккаунта снимает подписку на сервере, но оставляет её в браузере', async () => {
    setupBrowser('granted', subscription)
    const { detachWebPush } = await load()

    await detachWebPush('token')
    expect(api.unsubscribeWebPush).toHaveBeenCalledWith(subscription.endpoint, 'token')
    // Разрешение уже дано — отбирать его и спрашивать заново при следующем входе незачем
    expect(subscription.unsubscribe).not.toHaveBeenCalled()
  })
})

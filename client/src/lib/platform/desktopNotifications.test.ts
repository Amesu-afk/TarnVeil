// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Системные уведомления есть ТОЛЬКО в десктопной сборке: там их рисует Windows, и
// выглядят они родными. В браузере канал выключен намеренно (см. lib/webPush), и
// случайно включить его здесь нельзя — иначе вернётся ровно та чужеродная плашка,
// от которой отказались.
//
// Команды плагина зовутся напрямую через invoke — почему именно так, см. комментарий
// в самом модуле: его JS-обёртка спрашивает разрешение у WebView, а не у системы.

const core = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => core)

const platform = vi.hoisted(() => ({ IS_TAURI: true }))
vi.mock('./platform', () => platform)

const GRANTED = 'plugin:notification|is_permission_granted'
const REQUEST = 'plugin:notification|request_permission'
const NOTIFY = 'plugin:notification|notify'

async function load() {
  return import('./desktopNotifications')
}

beforeEach(() => {
  vi.resetModules()
  platform.IS_TAURI = true
  core.invoke.mockReset().mockImplementation(async (cmd: string) => (cmd === GRANTED ? true : undefined))
})
afterEach(() => vi.unstubAllGlobals())

describe('уведомления десктопной сборки', () => {
  it('показываются в Tauri', async () => {
    const { showDesktopNotification } = await load()
    await showDesktopNotification('anna', 'привет')
    expect(core.invoke).toHaveBeenCalledWith(NOTIFY, { options: { title: 'anna', body: 'привет' } })
  })

  it('в браузере не показываются вовсе', async () => {
    platform.IS_TAURI = false
    const { showDesktopNotification, desktopNotificationsAvailable } = await load()
    expect(desktopNotificationsAvailable()).toBe(false)
    await showDesktopNotification('anna', 'привет')
    expect(core.invoke).not.toHaveBeenCalled()
  })

  it('разрешение спрашиваем только когда его ещё нет', async () => {
    core.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === GRANTED) return false
      if (cmd === REQUEST) return 'granted'
      return undefined
    })
    const { showDesktopNotification } = await load()
    await showDesktopNotification('anna', 'раз')
    await showDesktopNotification('anna', 'два')

    expect(core.invoke.mock.calls.filter(([cmd]) => cmd === REQUEST)).toHaveLength(1)
    expect(core.invoke.mock.calls.filter(([cmd]) => cmd === NOTIFY)).toHaveLength(2)
  })

  it('отказ запоминаем и больше не пристаём', async () => {
    core.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === GRANTED) return false
      if (cmd === REQUEST) return 'denied'
      return undefined
    })
    const { showDesktopNotification } = await load()
    await showDesktopNotification('anna', 'раз')
    await showDesktopNotification('anna', 'два')

    expect(core.invoke.mock.calls.filter(([cmd]) => cmd === REQUEST)).toHaveLength(1)
    expect(core.invoke.mock.calls.some(([cmd]) => cmd === NOTIFY)).toBe(false)
  })

  it('случайный сбой НЕ отключает уведомления навсегда', async () => {
    // Отдельный случай, найденный живой проверкой: раньше первая же осечка кэшировалась
    // как отказ, и до перезапуска приложения уведомлений больше не было.
    let firstCall = true
    core.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === GRANTED) {
        if (firstCall) {
          firstCall = false
          throw new Error('плагин ещё не поднялся')
        }
        return true
      }
      return undefined
    })
    const { showDesktopNotification } = await load()

    await showDesktopNotification('anna', 'первая — не выйдет')
    expect(core.invoke.mock.calls.some(([cmd]) => cmd === NOTIFY)).toBe(false)

    await showDesktopNotification('anna', 'вторая — должна дойти')
    expect(core.invoke.mock.calls.some(([cmd]) => cmd === NOTIFY)).toBe(true)
  })

  it('своя плашка показывается отдельным окном', async () => {
    const { showDesktopToast } = await load()
    const toast = { id: 'm1', userId: 'u1', name: 'anna', avatarUrl: null, text: 'привет' }
    await showDesktopToast(toast)

    const [cmd, args] = core.invoke.mock.calls.find(([c]) => c === 'notify_show') ?? []
    expect(cmd).toBe('notify_show')
    expect((args as { payload: unknown }).payload).toEqual(toast)
  })

  it('если окно не поднялось — уведомление всё равно доходит системным', async () => {
    core.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'notify_show') throw new Error('окно не создано')
      if (cmd === GRANTED) return true
      return undefined
    })
    const { showDesktopToast } = await load()
    await showDesktopToast({ id: 'm1', userId: 'u1', name: 'anna', avatarUrl: null, text: 'привет' })

    // Запасной путь: человек узнает о сообщении, даже если своё окно подвело
    expect(core.invoke).toHaveBeenCalledWith(NOTIFY, { options: { title: 'anna', body: 'привет' } })
  })

  it('в браузере своя плашка не показывается', async () => {
    platform.IS_TAURI = false
    const { showDesktopToast } = await load()
    await showDesktopToast({ id: 'm1', userId: 'u1', name: 'anna', avatarUrl: null, text: 'привет' })
    expect(core.invoke).not.toHaveBeenCalled()
  })

  it('«окно на виду» требует и видимости, и фокуса', async () => {
    const { appIsInFocus } = await load()
    const setState = (hidden: boolean, focused: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
      document.hasFocus = () => focused
    }
    // Окно не свёрнуто, но закрыто другим — плашку внутри приложения там никто не увидит
    setState(false, false)
    expect(appIsInFocus()).toBe(false)
    setState(true, true)
    expect(appIsInFocus()).toBe(false)
    setState(false, true)
    expect(appIsInFocus()).toBe(true)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  registration: undefined as undefined | ((token: { value: string }) => void),
  unregisterPush: vi.fn(),
  registerPush: vi.fn(),
  clearNativeNotificationSession: vi.fn(),
  removeAllListeners: vi.fn(),
  removeAllDeliveredNotifications: vi.fn(),
  addListener: vi.fn(),
  createChannel: vi.fn(),
  requestPermissions: vi.fn(),
  register: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }))
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    createChannel: mocks.createChannel,
    removeAllListeners: mocks.removeAllListeners,
    removeAllDeliveredNotifications: mocks.removeAllDeliveredNotifications,
    addListener: mocks.addListener,
    requestPermissions: mocks.requestPermissions,
    register: mocks.register,
  },
}))
vi.mock('./api', () => ({ api: { registerPush: mocks.registerPush, unregisterPush: mocks.unregisterPush } }))
vi.mock('../platform/nativeNotifications', () => ({
  clearNativeNotificationSession: mocks.clearNativeNotificationSession,
  onNativeNotificationAction: vi.fn(async () => ({ remove: vi.fn() })),
}))

describe('native push logout', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.registration = undefined
    mocks.createChannel.mockResolvedValue(undefined)
    mocks.removeAllListeners.mockResolvedValue(undefined)
    mocks.removeAllDeliveredNotifications.mockResolvedValue(undefined)
    mocks.addListener.mockImplementation(async (event: string, listener: (value: never) => void) => {
      if (event === 'registration') mocks.registration = listener as unknown as (token: { value: string }) => void
      return { remove: vi.fn() }
    })
    mocks.requestPermissions.mockResolvedValue({ receive: 'granted' })
    mocks.register.mockResolvedValue(undefined)
    mocks.registerPush.mockResolvedValue(undefined)
    mocks.clearNativeNotificationSession.mockResolvedValue(undefined)
    mocks.unregisterPush.mockResolvedValue(undefined)
  })

  it('clears native secrets and shown notifications before network unregister finishes', async () => {
    let finishUnregister: (() => void) | undefined
    mocks.unregisterPush.mockReturnValue(new Promise<void>((resolve) => { finishUnregister = resolve }))
    const { initPush, stopPush } = await import('./push')
    await initPush('auth-token')
    mocks.registration?.({ value: 'push-token' })
    await Promise.resolve()

    const stopping = stopPush('auth-token')
    await Promise.resolve()

    expect(mocks.clearNativeNotificationSession).toHaveBeenCalledOnce()
    expect(mocks.removeAllDeliveredNotifications).toHaveBeenCalledOnce()
    expect(mocks.unregisterPush).toHaveBeenCalledWith('push-token', 'auth-token')
    finishUnregister?.()
    await stopping
  })
})

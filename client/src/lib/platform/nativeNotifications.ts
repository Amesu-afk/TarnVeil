import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

interface NotificationBridgePlugin {
  setSession(options: { userId: string; authToken: string; privateKeyPkcs8?: string }): Promise<void>
  clearSession(): Promise<void>
  addListener(
    eventName: 'notificationAction',
    listener: (data: Record<string, unknown>) => void,
  ): Promise<PluginListenerHandle>
}

const NotificationBridge = registerPlugin<NotificationBridgePlugin>('NotificationBridge')

export async function syncNativeNotificationSession(options: {
  userId: string
  authToken: string
  privateKeyPkcs8?: string
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  await NotificationBridge.setSession(options)
}

export async function clearNativeNotificationSession(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  await NotificationBridge.clearSession()
}

export async function onNativeNotificationAction(
  listener: (data: Record<string, unknown>) => void,
): Promise<PluginListenerHandle | null> {
  if (!Capacitor.isNativePlatform()) return null
  return NotificationBridge.addListener('notificationAction', listener)
}

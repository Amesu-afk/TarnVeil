import { Capacitor } from '@capacitor/core'
import { IS_DESKTOP } from './platform'

export function registerWebApp(): void {
  if (
    typeof window === 'undefined' ||
    !('serviceWorker' in navigator) ||
    Capacitor.isNativePlatform() ||
    IS_DESKTOP
  ) {
    return
  }

  const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  if (window.location.protocol !== 'https:' && !isLocal) return

  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // Установка PWA — удобство, а не критичный путь входа. Сбой регистрации
      // не должен мешать браузерной версии работать как раньше.
    })
  })
}

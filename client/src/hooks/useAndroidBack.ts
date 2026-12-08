import { useEffect } from 'react'
import { Capacitor } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'

// Аппаратная кнопка «Назад» на Android раньше оставалась на усмотрение WebView:
// открытая модалка/шторка не закрывалась, а на корневом экране можно было случайно
// выйти из приложения. Приоритет: закрыть верхний слой (ui/Modal и шторки понимают
// Escape) → шаг назад по истории → свернуть приложение, а не убить его.
export function useAndroidBack(): void {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    let listener: { remove: () => Promise<void> } | undefined
    void CapacitorApp.addListener('backButton', () => {
      if (document.querySelector('.ui-modal-overlay')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        return
      }
      if (window.history.length > 1) {
        window.history.back()
        return
      }
      void CapacitorApp.minimizeApp()
    }).then((handle) => {
      listener = handle
    })
    return () => {
      void listener?.remove()
    }
  }, [])
}

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getVersion } from '@tauri-apps/api/app'
import { IS_TAURI } from './platform'

// Мост «страница ↔ оболочка» для обновлений приложения: Electron отдаёт его из
// preload.cjs (window.electronApp), Tauri — те же операции через invoke/события.
// DesktopUpdatePrompt работает с этим интерфейсом и не знает, какая оболочка под ним.

export interface DownloadProgress {
  percent: number
  bytesDownloaded: number
  totalBytes: number
}

export interface DesktopAppBridge {
  getVersion(): Promise<string>
  // sha256 обязателен для Tauri (Rust сверяет с манифестом), Electron его игнорирует
  downloadAndInstallUpdate(url: string, sha256?: string): Promise<void>
  // Возвращает функцию отписки — модалка снимает слушатель при размонтировании
  onUpdateDownloadProgress(callback: (progress: DownloadProgress) => void): () => void
}

const tauriBridge: DesktopAppBridge = {
  getVersion: () => getVersion(),
  downloadAndInstallUpdate: (url, sha256) =>
    invoke('download_and_install_update', { url, sha256: sha256 ?? '' }),
  onUpdateDownloadProgress: (callback) => {
    // listen() асинхронный: если отписались раньше, чем он успел подключиться,
    // снимаем слушатель сразу после подключения
    let active = true
    const unlistenPromise = listen<DownloadProgress>('update-download-progress', (event) => {
      if (active) callback(event.payload)
    })
    return () => {
      active = false
      void unlistenPromise.then((unlisten) => unlisten())
    }
  },
}

export function desktopApp(): DesktopAppBridge | null {
  const electron = (window as { electronApp?: DesktopAppBridge }).electronApp
  if (electron) return electron
  if (IS_TAURI) return tauriBridge
  return null
}

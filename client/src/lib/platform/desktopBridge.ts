import { getVersion } from '@tauri-apps/api/app'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { IS_TAURI } from './platform'

export interface DownloadProgress {
  percent: number
  bytesDownloaded: number
  totalBytes: number
}

export interface NativeDesktopUpdate {
  installedVersion: string
  version: string
  notes: string[]
  downloadUrl?: string
  sha256?: string
}

export interface DesktopAppBridge {
  getVersion(): Promise<string>
  checkForUpdate?(): Promise<NativeDesktopUpdate | null>
  // Electron ignores renderer-provided values and uses the manifest verified
  // in its main process. Tauri installs the object verified by its updater plugin.
  downloadAndInstallUpdate(url: string, sha256?: string): Promise<void>
  onUpdateDownloadProgress(callback: (progress: DownloadProgress) => void): () => void
}

let pendingTauriUpdate: Update | null = null
const tauriProgressListeners = new Set<(progress: DownloadProgress) => void>()

function emitTauriProgress(progress: DownloadProgress) {
  for (const listener of tauriProgressListeners) listener(progress)
}

const tauriBridge: DesktopAppBridge = {
  getVersion: () => getVersion(),
  checkForUpdate: async () => {
    if (pendingTauriUpdate) {
      await pendingTauriUpdate.close().catch(() => {})
      pendingTauriUpdate = null
    }

    const update = await check({ timeout: 15_000 })
    if (!update) return null
    pendingTauriUpdate = update
    return {
      installedVersion: update.currentVersion,
      version: update.version,
      notes: update.body?.split('\n').map((note) => note.trim()).filter(Boolean) ?? [],
    }
  },
  downloadAndInstallUpdate: async () => {
    const update = pendingTauriUpdate
    if (!update) throw new Error('Сначала проверьте наличие обновления')

    let bytesDownloaded = 0
    let totalBytes = 0
    await update.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        bytesDownloaded = 0
        totalBytes = event.data.contentLength ?? 0
      } else if (event.event === 'Progress') {
        bytesDownloaded += event.data.chunkLength
      } else {
        bytesDownloaded = totalBytes || bytesDownloaded
      }
      const percent = event.event === 'Finished'
        ? 100
        : totalBytes > 0
          ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100))
          : 0
      emitTauriProgress({ percent, bytesDownloaded, totalBytes })
    })
    await relaunch()
  },
  onUpdateDownloadProgress: (callback) => {
    tauriProgressListeners.add(callback)
    return () => tauriProgressListeners.delete(callback)
  },
}

export function desktopApp(): DesktopAppBridge | null {
  const electron = (window as { electronApp?: DesktopAppBridge }).electronApp
  if (electron) return electron
  if (IS_TAURI) return tauriBridge
  return null
}

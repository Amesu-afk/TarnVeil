import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { appOrigin, IS_ELECTRON } from '../lib/api'
import Modal from './ui/Modal'
import type { UpdateCheckResult } from './AndroidUpdatePrompt'

// Проверка обновлений десктоп-приложения (Windows/Electron) — зеркало AndroidUpdatePrompt.
// Разница в механике установки: Android качает APK нативным плагином, здесь установщик
// скачивает и запускает главный процесс Electron (мост window.electronApp из preload.cjs),
// после чего приложение закрывается само — NSIS-установщик обновляет файлы и ставит новую
// версию поверх. Манифест — client/public/desktop-release.json (аналог android-release.json):
// при выкладке нового exe на /download/ манифест обязан получить ту же версию.

interface DesktopRelease {
  version: string
  publishedAt?: string
  downloadUrl: string
  notes: string[]
}

interface AvailableUpdate {
  installedVersion: string
  release: DesktopRelease
}

interface DownloadProgress {
  percent: number
  bytesDownloaded: number
  totalBytes: number
}

interface ElectronAppBridge {
  getVersion(): Promise<string>
  downloadAndInstallUpdate(url: string): Promise<void>
  onUpdateDownloadProgress(callback: (progress: DownloadProgress) => void): () => void
}

interface DesktopUpdateContextValue {
  supported: boolean
  checking: boolean
  installing: boolean
  installedVersion: string | null
  availableVersion: string | null
  progress: DownloadProgress | null
  error: string
  checkForUpdates: (manual?: boolean) => Promise<UpdateCheckResult>
  startUpdate: () => Promise<void>
}

const DISMISSED_VERSION_KEY = 'tarnveil.desktopUpdate.dismissedVersion'
const DesktopUpdateContext = createContext<DesktopUpdateContextValue | null>(null)

function electronApp(): ElectronAppBridge | null {
  return (window as { electronApp?: ElectronAppBridge }).electronApp ?? null
}

// Манифест в dev берём с Vite-origin (страница dev-Electron открыта с 127.0.0.1:5173,
// и public/ раздаётся оттуда же), в собранном приложении — с прод-домена: страница
// открыта с file://, и origin никуда бы не указал.
function manifestOrigin(): string {
  return import.meta.env.DEV ? window.location.origin : appOrigin()
}

// «1.6.10» новее «1.6.9»: сравниваем по числовым частям, а не как строки
function isNewerVersion(candidate: string, installed: string): boolean {
  const a = candidate.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = installed.split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

function parseRelease(value: unknown): DesktopRelease | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.version !== 'string' || !/^\d+(\.\d+)*$/.test(candidate.version.trim())) return null
  if (typeof candidate.downloadUrl !== 'string' || !candidate.downloadUrl.trim()) return null

  // Скачивание разрешено только с нашего домена — тот же принцип, что и у Android-манифеста
  // (плюс главный процесс проверяет хост ещё раз на своей стороне).
  let downloadUrl: URL
  try {
    downloadUrl = new URL(candidate.downloadUrl, appOrigin())
  } catch {
    return null
  }
  if (downloadUrl.protocol !== 'https:' || downloadUrl.origin !== appOrigin()) return null

  return {
    version: candidate.version.trim(),
    publishedAt: typeof candidate.publishedAt === 'string' ? candidate.publishedAt : undefined,
    downloadUrl: downloadUrl.toString(),
    notes: Array.isArray(candidate.notes)
      ? candidate.notes.filter((note): note is string => typeof note === 'string' && Boolean(note.trim()))
      : [],
  }
}

// Сообщения об ошибке из ipcMain.handle долетают с техническим префиксом
// «Error invoking remote method '…': Error: …» — оставляем только суть.
function cleanIpcError(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  return message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
}

export function useDesktopUpdate(): DesktopUpdateContextValue {
  const value = useContext(DesktopUpdateContext)
  if (!value) throw new Error('useDesktopUpdate must be used inside DesktopUpdateProvider')
  return value
}

export function DesktopUpdateProvider({ children }: { children: ReactNode }) {
  const supported = IS_ELECTRON && !!electronApp()
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [installedVersion, setInstalledVersion] = useState<string | null>(null)
  const [progress, setProgress] = useState<DownloadProgress | null>(null)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)

  useEffect(() => () => {
    mountedRef.current = false
  }, [])

  async function checkForUpdates(manual = false): Promise<UpdateCheckResult> {
    const bridge = electronApp()
    if (!supported || !bridge) return 'unsupported'
    setChecking(true)
    setError('')
    try {
      const [version, response] = await Promise.all([
        bridge.getVersion(),
        fetch(`${manifestOrigin()}/desktop-release.json?t=${Date.now()}`, {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }),
      ])
      if (!response.ok) throw new Error('Сервер обновлений временно недоступен')

      const release = parseRelease(await response.json())
      if (!release || !version) throw new Error('Не удалось прочитать данные версии')
      if (!mountedRef.current) return 'error'

      setInstalledVersion(version)
      if (!isNewerVersion(release.version, version)) {
        setUpdate(null)
        return 'current'
      }

      const dismissed = localStorage.getItem(DISMISSED_VERSION_KEY)
      if (!manual && dismissed === release.version) return 'available'

      setUpdate({ installedVersion: version, release })
      return 'available'
    } catch (reason) {
      if (mountedRef.current) {
        setError(reason instanceof Error ? reason.message : 'Не удалось проверить обновления')
      }
      return 'error'
    } finally {
      if (mountedRef.current) setChecking(false)
    }
  }

  useEffect(() => {
    if (!supported) return
    // Версию показываем сразу (в настройках), даже если сервер обновлений недоступен
    void electronApp()?.getVersion().then((version) => {
      if (mountedRef.current) setInstalledVersion(version)
    }).catch(() => {})
    void checkForUpdates(false)
    // Автоматическая проверка выполняется один раз при запуске приложения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported])

  function dismissUpdate() {
    if (installing) return
    if (update) localStorage.setItem(DISMISSED_VERSION_KEY, update.release.version)
    setUpdate(null)
    setProgress(null)
    setError('')
  }

  async function startUpdate() {
    const bridge = electronApp()
    if (!update || installing || !bridge) return
    setInstalling(true)
    setProgress({ percent: 0, bytesDownloaded: 0, totalBytes: 0 })
    setError('')
    const unsubscribe = bridge.onUpdateDownloadProgress((next) => {
      if (mountedRef.current) setProgress(next)
    })
    try {
      await bridge.downloadAndInstallUpdate(update.release.downloadUrl)
      // Установщик запущен — приложение сейчас закроет главный процесс, состояние не трогаем
    } catch (reason) {
      if (mountedRef.current) {
        setError(cleanIpcError(reason) || 'Не удалось загрузить обновление')
        setInstalling(false)
      }
    } finally {
      unsubscribe()
    }
  }

  const context = useMemo<DesktopUpdateContextValue>(() => ({
    supported,
    checking,
    installing,
    installedVersion,
    availableVersion: update?.release.version ?? null,
    progress,
    error,
    checkForUpdates,
    startUpdate,
  }), [supported, checking, installing, installedVersion, update, progress, error])

  // Классы android-update-* переиспользуем сознательно: модалка выглядит одинаково
  // на обеих платформах, отличается только текст про механику установки.
  return (
    <DesktopUpdateContext.Provider value={context}>
      {children}
      {update && (
        <Modal
          title="Доступно обновление"
          onClose={dismissUpdate}
          width={420}
          className="android-update-modal"
          overlayClassName="android-update-overlay"
        >
          <div className="android-update-version">
            <span>Установлена: {update.installedVersion}</span>
            <span>Новая: {update.release.version}</span>
          </div>
          {update.release.notes.length > 0 && (
            <ul className="android-update-notes">
              {update.release.notes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          )}
          {installing && progress && (
            <div className="android-update-progress" aria-live="polite">
              <div className="android-update-progress-label">
                <span>Загрузка обновления</span>
                <b>{progress.percent}%</b>
              </div>
              <div className="android-update-progress-track">
                <span style={{ width: `${progress.percent}%` }} />
              </div>
            </div>
          )}
          <p className="android-update-hint">
            {installing
              ? 'После загрузки запустится установщик, а приложение закроется само.'
              : 'Установщик скачается и запустится автоматически — приложение закроется на время установки.'}
          </p>
          {error && <div className="android-update-error">{error}</div>}
          <div className="android-update-actions">
            <button type="button" className="android-update-later" onClick={dismissUpdate} disabled={installing}>
              Не напоминать
            </button>
            <button type="button" className="primary" disabled={installing} onClick={() => void startUpdate()}>
              {installing ? `Загрузка ${progress?.percent ?? 0}%` : 'Обновить'}
            </button>
          </div>
        </Modal>
      )}
    </DesktopUpdateContext.Provider>
  )
}

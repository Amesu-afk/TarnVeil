import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from '@capacitor/core'
import { appOrigin } from '../lib/net/api'
import Modal from './ui/Modal'

interface AndroidRelease {
  versionCode: number
  versionName: string
  publishedAt?: string
  downloadUrl: string
  sha256: string
  notes: string[]
}

interface AvailableUpdate {
  installedVersion: string
  installedBuild: number
  release: AndroidRelease
}

interface DownloadProgress {
  percent: number
  bytesDownloaded: number
  totalBytes: number
}

interface NativeAppUpdatePlugin {
  downloadAndInstall(options: { url: string; sha256: string }): Promise<void>
  addListener(
    eventName: 'downloadProgress',
    listener: (progress: DownloadProgress) => void,
  ): Promise<PluginListenerHandle>
}

export type UpdateCheckResult = 'available' | 'current' | 'unsupported' | 'error'

interface AndroidUpdateContextValue {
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

const AppUpdate = registerPlugin<NativeAppUpdatePlugin>('AppUpdate')
const DISMISSED_VERSION_KEY = 'tarnveil.androidUpdate.dismissedVersionCode'
const AndroidUpdateContext = createContext<AndroidUpdateContextValue | null>(null)

function parseRelease(value: unknown): AndroidRelease | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Record<string, unknown>
  if (!Number.isInteger(candidate.versionCode) || Number(candidate.versionCode) < 1) return null
  if (typeof candidate.versionName !== 'string' || !candidate.versionName.trim()) return null
  if (typeof candidate.downloadUrl !== 'string' || !candidate.downloadUrl.trim()) return null

  let downloadUrl: URL
  try {
    downloadUrl = new URL(candidate.downloadUrl, appOrigin())
  } catch {
    return null
  }
  if (downloadUrl.protocol !== 'https:' || downloadUrl.origin !== appOrigin()) return null
  const sha256 = typeof candidate.sha256 === 'string' ? candidate.sha256.trim().toLowerCase() : ''
  if (!/^[a-f0-9]{64}$/.test(sha256)) return null

  return {
    versionCode: Number(candidate.versionCode),
    versionName: candidate.versionName.trim(),
    publishedAt: typeof candidate.publishedAt === 'string' ? candidate.publishedAt : undefined,
    downloadUrl: downloadUrl.toString(),
    sha256,
    notes: Array.isArray(candidate.notes)
      ? candidate.notes.filter((note): note is string => typeof note === 'string' && Boolean(note.trim()))
      : [],
  }
}

export function useAndroidUpdate(): AndroidUpdateContextValue {
  const value = useContext(AndroidUpdateContext)
  if (!value) throw new Error('useAndroidUpdate must be used inside AndroidUpdateProvider')
  return value
}

export function AndroidUpdateProvider({ children }: { children: ReactNode }) {
  // Самообновление есть только в APK с tarnveil.ru (флейвор `direct`). В сборке
  // для каталогов приложений нативный плагин не зарегистрирован — обновление там
  // доставляет сам каталог, и предлагать скачать APK мимо него нельзя.
  const supported = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('AppUpdate')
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
    if (!supported) return 'unsupported'
    setChecking(true)
    setError('')
    try {
      const [appInfo, response] = await Promise.all([
        CapacitorApp.getInfo(),
        fetch(`${appOrigin()}/android-release.json?t=${Date.now()}`, {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }),
      ])
      if (!response.ok) throw new Error('Сервер обновлений временно недоступен')

      const release = parseRelease(await response.json())
      const installedBuild = Number.parseInt(appInfo.build, 10)
      if (!release || !Number.isFinite(installedBuild)) throw new Error('Не удалось прочитать данные версии')
      if (!mountedRef.current) return 'error'

      setInstalledVersion(appInfo.version)
      if (release.versionCode <= installedBuild) {
        setUpdate(null)
        return 'current'
      }

      const dismissed = Number.parseInt(localStorage.getItem(DISMISSED_VERSION_KEY) || '', 10)
      if (!manual && dismissed === release.versionCode) return 'available'

      setUpdate({ installedVersion: appInfo.version, installedBuild, release })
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
    void checkForUpdates(false)
    // Автоматическая проверка выполняется один раз при запуске приложения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported])

  function dismissUpdate() {
    if (installing) return
    if (update) localStorage.setItem(DISMISSED_VERSION_KEY, String(update.release.versionCode))
    setUpdate(null)
    setProgress(null)
    setError('')
  }

  async function startUpdate() {
    if (!update || installing) return
    setInstalling(true)
    setProgress({ percent: 0, bytesDownloaded: 0, totalBytes: 0 })
    setError('')
    let listener: PluginListenerHandle | null = null
    try {
      listener = await AppUpdate.addListener('downloadProgress', (next) => {
        if (mountedRef.current) setProgress(next)
      })
      await AppUpdate.downloadAndInstall({ url: update.release.downloadUrl, sha256: update.release.sha256 })
      if (mountedRef.current) setInstalling(false)
    } catch (reason) {
      if (mountedRef.current) {
        setError(reason instanceof Error ? reason.message : 'Не удалось загрузить обновление')
        setInstalling(false)
      }
    } finally {
      await listener?.remove()
    }
  }

  const context: AndroidUpdateContextValue = {
    supported,
    checking,
    installing,
    installedVersion,
    availableVersion: update?.release.versionName ?? null,
    progress,
    error,
    checkForUpdates,
    startUpdate,
  }

  return (
    <AndroidUpdateContext.Provider value={context}>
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
            <span>Новая: {update.release.versionName}</span>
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
              ? 'Не закрывайте приложение. После загрузки откроется системное окно установки Android.'
              : 'APK загрузится прямо в приложении. Переходить в браузер не потребуется.'}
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
    </AndroidUpdateContext.Provider>
  )
}

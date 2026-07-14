import { useEffect, useState } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { appOrigin } from '../lib/api'
import Modal from './ui/Modal'

interface AndroidRelease {
  versionCode: number
  versionName: string
  publishedAt?: string
  downloadUrl: string
  notes: string[]
}

interface AvailableUpdate {
  installedVersion: string
  release: AndroidRelease
}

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

  return {
    versionCode: Number(candidate.versionCode),
    versionName: candidate.versionName.trim(),
    publishedAt: typeof candidate.publishedAt === 'string' ? candidate.publishedAt : undefined,
    downloadUrl: downloadUrl.toString(),
    notes: Array.isArray(candidate.notes)
      ? candidate.notes.filter((note): note is string => typeof note === 'string' && Boolean(note.trim()))
      : [],
  }
}

export default function AndroidUpdatePrompt() {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [opening, setOpening] = useState(false)

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return
    let cancelled = false

    async function checkForUpdate() {
      const [appInfo, response] = await Promise.all([
        CapacitorApp.getInfo(),
        fetch(`${appOrigin()}/android-release.json?t=${Date.now()}`, {
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }),
      ])
      if (!response.ok) return

      const release = parseRelease(await response.json())
      const installedBuild = Number.parseInt(appInfo.build, 10)
      if (!release || !Number.isFinite(installedBuild) || release.versionCode <= installedBuild || cancelled) return

      setUpdate({ installedVersion: appInfo.version, release })
    }

    void checkForUpdate().catch(() => {
      // Обновление не должно мешать запуску приложения при отсутствии сети.
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (!update) return null

  async function openDownload() {
    setOpening(true)
    try {
      await Browser.open({ url: update!.release.downloadUrl })
    } finally {
      setOpening(false)
    }
  }

  return (
    <Modal
      title="Доступно обновление"
      onClose={() => setUpdate(null)}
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
      <p className="android-update-hint">
        APK откроется в браузере. После загрузки Android предложит установить новую версию поверх текущей.
      </p>
      <div className="android-update-actions">
        <button type="button" className="android-update-later" onClick={() => setUpdate(null)}>
          Позже
        </button>
        <button type="button" className="primary" disabled={opening} onClick={() => void openDownload()}>
          {opening ? 'Открываем…' : 'Обновить'}
        </button>
      </div>
    </Modal>
  )
}

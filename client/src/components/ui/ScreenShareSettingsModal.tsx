import { useEffect, useRef, useState, type FormEvent } from 'react'
import Modal from './Modal'
import { IS_ELECTRON } from '../../lib/platform/platform'
import {
  type ScreenShareFrameRate,
  type ScreenShareResolution,
  type ScreenShareSettings,
} from '../../lib/screenShare'
import './screenShareSettings.css'

export default function ScreenShareSettingsModal({ initialSettings, onStart, onClose }: {
  initialSettings: ScreenShareSettings
  onStart: (settings: ScreenShareSettings) => Promise<void>
  onClose: (cancelPending: boolean) => void
}) {
  const [settings, setSettings] = useState(initialSettings)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const startingRef = useRef(false)
  const formRef = useRef<HTMLFormElement>(null)
  const supported = typeof navigator.mediaDevices?.getDisplayMedia === 'function'

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const modal = formRef.current?.closest('.ui-modal')
    formRef.current?.querySelector<HTMLSelectElement>('select')?.focus()

    function trapFocus(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !modal) return
      const controls = [...modal.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled), input:not(:disabled)')]
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!modal.contains(document.activeElement)) {
        event.preventDefault()
        first?.focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', trapFocus)
    return () => {
      document.removeEventListener('keydown', trapFocus)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (startingRef.current || !supported) return
    startingRef.current = true
    setStarting(true)
    setError('')
    try {
      // Start capture directly in this click/submit event: getDisplayMedia needs
      // transient user activation and cannot be deferred to a React effect.
      await onStart(settings)
    } catch (cause) {
      if (cause instanceof DOMException && (cause.name === 'NotAllowedError' || cause.name === 'AbortError')) {
        setError('Демонстрация не запущена. Выберите источник и разрешите доступ к экрану.')
      } else {
        setError('Не удалось запустить демонстрацию. Попробуйте ещё раз.')
      }
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }

  return (
    <Modal
      onClose={() => onClose(startingRef.current)}
      width={440}
      className="screen-share-settings-modal"
      overlayClassName="screen-share-settings-overlay"
      portal
    >
      <form ref={formRef} role="dialog" aria-modal="true" aria-busy={starting} aria-labelledby="screen-share-settings-title" onSubmit={submit}>
        <h2 id="screen-share-settings-title" className="ui-modal-title">Настройки демонстрации</h2>
        <div className="screen-share-settings-fields">
          <label className="screen-share-settings-field">
            <span>Разрешение</span>
            <select
              value={settings.resolution}
              disabled={starting}
              onChange={(event) => setSettings({ ...settings, resolution: Number(event.target.value) as ScreenShareResolution })}
            >
              <option value={720}>720p · 1280×720</option>
              <option value={1080}>1080p · 1920×1080</option>
              <option value={1440}>1440p · 2560×1440</option>
            </select>
          </label>
          <label className="screen-share-settings-field">
            <span>Частота кадров</span>
            <select
              value={settings.frameRate}
              disabled={starting}
              onChange={(event) => setSettings({ ...settings, frameRate: Number(event.target.value) as ScreenShareFrameRate })}
            >
              <option value={30}>30 FPS</option>
              <option value={60}>60 FPS</option>
            </select>
          </label>
        </div>
        <label className="screen-share-settings-audio">
          <input
            type="checkbox"
            checked={settings.audio}
            disabled={starting}
            onChange={(event) => setSettings({ ...settings, audio: event.target.checked })}
          />
          <span>Передавать звук</span>
        </label>
        {settings.audio && <p className="screen-share-settings-hint">Передача звука зависит от выбранного источника и поддержки устройства.</p>}
        <p className="screen-share-settings-hint">
          {IS_ELECTRON
            ? 'Будет показан основной монитор.'
            : 'После нажатия «Начать демонстрацию» выберите экран, окно или вкладку.'}
        </p>
        {!supported && <p className="screen-share-settings-error" role="alert">Демонстрация экрана недоступна на этом устройстве.</p>}
        {error && <p className="screen-share-settings-error" role="alert">{error}</p>}
        <div className="screen-share-settings-actions">
          <button type="button" className="screen-share-settings-cancel" onClick={() => onClose(startingRef.current)}>Отмена</button>
          <button type="submit" className="screen-share-settings-start" disabled={starting || !supported}>
            {starting ? 'Запуск…' : 'Начать демонстрацию'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

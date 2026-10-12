import { useEffect, useRef, useState, type FormEvent } from 'react'
import Modal from './Modal'
import { Icon } from './Icon'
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
    formRef.current?.querySelector<HTMLSelectElement>('select')?.focus()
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
      ariaLabel="Настройки демонстрации"
      width={440}
      className="screen-share-settings-modal"
      overlayClassName="screen-share-settings-overlay"
      portal
    >
      <form ref={formRef} aria-busy={starting} aria-labelledby="screen-share-settings-title" onSubmit={submit}>
        <div className="screen-share-settings-heading">
          <span className="screen-share-settings-icon"><Icon name="screen" size={20} /></span>
          <h2 id="screen-share-settings-title" className="ui-modal-title">Настройки демонстрации</h2>
        </div>
        <div className="screen-share-settings-fields">
          <label className="screen-share-settings-field">
            <span>Разрешение</span>
            <span className="screen-share-settings-select">
              <select
                value={settings.resolution}
                disabled={starting}
                onChange={(event) => setSettings({ ...settings, resolution: Number(event.target.value) as ScreenShareResolution })}
              >
                <option value={720}>720p · 1280×720</option>
                <option value={1080}>1080p · 1920×1080</option>
                <option value={1440}>1440p · 2560×1440</option>
              </select>
              <Icon name="chevron" size={16} />
            </span>
          </label>
          <label className="screen-share-settings-field">
            <span>Частота кадров</span>
            <span className="screen-share-settings-select">
              <select
                value={settings.frameRate}
                disabled={starting}
                onChange={(event) => setSettings({ ...settings, frameRate: Number(event.target.value) as ScreenShareFrameRate })}
              >
                <option value={30}>30 FPS</option>
                <option value={60}>60 FPS</option>
              </select>
              <Icon name="chevron" size={16} />
            </span>
          </label>
        </div>
        <label className="screen-share-settings-audio">
          <span className="screen-share-settings-audio-label">
            <Icon name="speaker" size={18} />
            <span>Передавать звук</span>
          </span>
          <input
            type="checkbox"
            className="toggle-switch"
            checked={settings.audio}
            disabled={starting}
            onChange={(event) => setSettings({ ...settings, audio: event.target.checked })}
          />
        </label>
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

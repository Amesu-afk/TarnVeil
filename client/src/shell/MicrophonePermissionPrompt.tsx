import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { useVoiceCtx } from '../app/VoiceProvider'
import { Icon } from '../components/ui/Icon'
import { IS_DESKTOP } from '../lib/platform/platform'
import './microphonePermissionPrompt.css'

// Общий баннер проблем с захватом: разрешение, отсутствие устройства и ошибки
// камеры/экрана/переключения. Раньше подсказка была только про permission-denied
// и только в браузере, остальные причины проглатывались.
export default function MicrophonePermissionPrompt() {
  const voice = useVoiceCtx()
  const [dismissed, setDismissed] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [retryFailed, setRetryFailed] = useState(false)

  const permissionDenied = voice.micIssue === 'permission-denied'
  const micUnavailable = voice.micIssue === 'not-found' || voice.micIssue === 'unavailable'
  const deviceError = voice.deviceError
  const activeBrowserCall = Boolean(voice.voiceChannelId)
    && !Capacitor.isNativePlatform()
    && !IS_DESKTOP

  // Новый повод показать баннер снимает прежнее «скрыть», но закрытие не
  // воскресает само: после dismiss ключ не меняется, пока ошибка та же.
  const promptKey = `${voice.voiceChannelId}:${voice.micIssue}:${deviceError}`
  useEffect(() => {
    setDismissed(false)
    setRetryFailed(false)
  }, [promptKey])

  if (!voice.voiceChannelId || dismissed) return null
  if (!permissionDenied && !micUnavailable && !deviceError) return null

  async function retry() {
    if (retrying) return
    setRetrying(true)
    setRetryFailed(false)
    const restored = await voice.retryMicrophone()
    if (!restored) setRetryFailed(true)
    setRetrying(false)
  }

  function dismiss() {
    setDismissed(true)
    if (deviceError) voice.clearDeviceError()
  }

  const browserPermissionHint = permissionDenied && activeBrowserCall
  const title = browserPermissionHint
    ? 'Разрешите доступ к микрофону'
    : deviceError
      ? 'Проблема с устройством'
      : permissionDenied
        ? 'Нет доступа к микрофону'
        : 'Микрофон недоступен'
  const text = browserPermissionHint
    ? 'Нажмите кнопку ниже — браузер покажет системный запрос, если разрешение ещё можно запросить. Если доступ уже заблокирован, откройте настройки сайта слева от адресной строки и выберите «Микрофон → Разрешить».'
    : deviceError
      ? deviceError
      : permissionDenied
        ? 'Разрешите доступ к микрофону в настройках системы (Windows: Параметры → Конфиденциальность → Микрофон; Android: Настройки приложения → Разрешения) и повторите.'
        : 'Подключите микрофон или выберите другое устройство в настройках звука.'

  return (
    <section className="mic-permission-prompt" role="alert" aria-live="assertive">
      <div className="mic-permission-prompt__icon">
        <Icon name="mic-off" size={22} />
      </div>
      <div className="mic-permission-prompt__content">
        <strong>{title}</strong>
        <p>{text}</p>
        {retryFailed && (
          <p className="mic-permission-prompt__error" role="status">
            Не удалось получить доступ. Проверьте разрешение и устройство, затем попробуйте ещё раз.
          </p>
        )}
        <div className="mic-permission-prompt__actions">
          <button
            type="button"
            className="mic-permission-prompt__retry"
            disabled={retrying}
            onClick={() => void retry()}
          >
            {retrying ? 'Проверяем…' : 'Проверить микрофон'}
          </button>
          <button
            type="button"
            className="mic-permission-prompt__dismiss"
            onClick={dismiss}
          >
            {deviceError ? 'Закрыть' : 'Пока без микрофона'}
          </button>
        </div>
      </div>
      <button
        type="button"
        className="mic-permission-prompt__close"
        aria-label="Скрыть подсказку"
        onClick={dismiss}
      >
        <Icon name="close" size={16} />
      </button>
    </section>
  )
}

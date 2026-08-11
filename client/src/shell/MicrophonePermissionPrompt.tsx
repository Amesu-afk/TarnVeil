import { useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { useVoiceCtx } from '../app/VoiceProvider'
import { Icon } from '../components/ui/Icon'
import { IS_DESKTOP } from '../lib/platform/platform'
import './microphonePermissionPrompt.css'

export default function MicrophonePermissionPrompt() {
  const voice = useVoiceCtx()
  const [dismissed, setDismissed] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [retryFailed, setRetryFailed] = useState(false)

  const permissionDenied = voice.micIssue === 'permission-denied'
  const activeBrowserCall = Boolean(voice.voiceChannelId)
    && !Capacitor.isNativePlatform()
    && !IS_DESKTOP

  useEffect(() => {
    if (!voice.voiceChannelId || !permissionDenied) {
      setDismissed(false)
      setRetryFailed(false)
    }
  }, [permissionDenied, voice.voiceChannelId])

  if (!activeBrowserCall || !permissionDenied || dismissed) return null

  async function retry() {
    if (retrying) return
    setRetrying(true)
    setRetryFailed(false)
    const restored = await voice.retryMicrophone()
    if (!restored) setRetryFailed(true)
    setRetrying(false)
  }

  return (
    <section className="mic-permission-prompt" role="alert" aria-live="assertive">
      <div className="mic-permission-prompt__icon">
        <Icon name="mic-off" size={22} />
      </div>
      <div className="mic-permission-prompt__content">
        <strong>Разрешите доступ к микрофону</strong>
        <p>
          Нажмите кнопку ниже — браузер покажет системный запрос, если разрешение
          ещё можно запросить. Если доступ уже заблокирован, откройте настройки
          сайта слева от адресной строки и выберите «Микрофон → Разрешить».
        </p>
        {retryFailed && (
          <p className="mic-permission-prompt__error" role="status">
            Браузер не разрешил доступ автоматически. Измените разрешение сайта
            и нажмите кнопку ещё раз.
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
            onClick={() => setDismissed(true)}
          >
            Пока без микрофона
          </button>
        </div>
      </div>
      <button
        type="button"
        className="mic-permission-prompt__close"
        aria-label="Скрыть подсказку"
        onClick={() => setDismissed(true)}
      >
        <Icon name="close" size={16} />
      </button>
    </section>
  )
}

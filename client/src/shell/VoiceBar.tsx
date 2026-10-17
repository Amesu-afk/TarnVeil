import { useVoiceCtx } from '../app/VoiceProvider'
import { Icon } from '../components/ui/Icon'
import TranslatedName from '../components/ui/TranslatedName'
import { cx } from '../lib/ui'

// Плавающий голос-бар: виден на любой странице, пока ты в голосовом канале.
export default function VoiceBar() {
  const v = useVoiceCtx()
  // во время звонка показываем плашку звонка (CallBar), а не канальный бар
  if (!v.voiceChannelId || v.callPeer) return null
  const screenSupported = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia

  return (
    <div className="voice-float">
      <div className="voice-float-info">
        <span className={cx('voice-float-status', v.micError && 'err')}>
          <span className="voice-float-signal" />
          {v.micError ? 'Нет микрофона' : 'Голос подключён'}
        </span>
        <TranslatedName name={v.voiceLabel} className="voice-float-label" />
      </div>
      <div className="voice-float-actions" role="group" aria-label="Управление голосом">
        {!v.micError && (
          <button
            className={cx('voice-float-btn', v.muted && 'off')}
            onClick={v.toggleMute}
            title={v.muted ? 'Включить микрофон' : 'Выключить микрофон'}
            aria-pressed={v.muted}
          >
            <Icon name={v.muted ? 'mic-off' : 'mic'} size={18} />
          </button>
        )}
        <button
          className={cx('voice-float-btn', v.deafened && 'off')}
          onClick={v.toggleDeafen}
          title={v.deafened ? 'Включить звук' : 'Заглушить звук'}
          aria-pressed={v.deafened}
        >
          <Icon name={v.deafened ? 'deafen' : 'headphones'} size={18} />
        </button>
        <button className={cx('voice-float-btn', v.screenOn && 'off')} onClick={v.toggleScreen}
          disabled={!v.screenOn && (!screenSupported || !v.isConnected)}
          title={v.screenOn ? 'Остановить демонстрацию' : !screenSupported ? 'Демонстрация недоступна' : !v.isConnected ? 'Подключение к комнате…' : 'Показать экран'}
          aria-label={v.screenOn ? 'Остановить демонстрацию' : 'Показать экран'} aria-pressed={v.screenOn}><Icon name="screen" size={18} /></button>
        <button className="voice-float-btn leave" onClick={v.leave} title="Отключиться от голоса">
          <Icon name="leave" size={18} />
        </button>
      </div>
    </div>
  )
}

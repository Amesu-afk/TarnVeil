import { IS_DESKTOP } from '../lib/net/api'

// Минимальный срез состояния обновления, нужный карточке версии.
export interface UpdateStateView {
  supported: boolean
  checking: boolean
  installing: boolean
  installedVersion: string | null
  progress: { percent: number } | null
}

// Вкладка «Обновления» настроек. Состояние и проверки остаются в SettingsModal
// (те же хуки питают экран «О приложении»), панель только показывает карточку
// под текущую платформу и зовёт переданные обработчики.
export default function SettingsUpdatesPanel({
  desktopUpdate,
  androidUpdate,
  updateMessage,
  onCheckDesktop,
  onCheckAndroid,
  onOpenAbout
}: {
  desktopUpdate: UpdateStateView
  androidUpdate: UpdateStateView
  updateMessage: string
  onCheckDesktop: () => void
  onCheckAndroid: () => void
  onOpenAbout: () => void
}) {
  return (
    <div className="settings-panel">
      {IS_DESKTOP ? (
        <>
          <label className="settings-label">Версия TarnVeil для Windows</label>
          <div className="settings-update-card">
            <div>
              <strong>{desktopUpdate.installedVersion ? `Установлена версия ${desktopUpdate.installedVersion}` : 'Проверка версии приложения'}</strong>
              <span>
                {desktopUpdate.supported
                  ? 'Можно вручную проверить обновление, даже если раньше вы отказались от установки.'
                  : 'Обновления в этой сборке недоступны.'}
              </span>
            </div>
            <button
              type="button"
              className="primary small"
              disabled={desktopUpdate.checking || desktopUpdate.installing || !desktopUpdate.supported}
              onClick={() => void onCheckDesktop()}
            >
              {desktopUpdate.checking ? 'Проверяем…' : 'Проверить обновления'}
            </button>
          </div>
          {desktopUpdate.installing && desktopUpdate.progress && (
            <div className="settings-update-progress">
              <span>Загрузка обновления</span>
              <b>{desktopUpdate.progress.percent}%</b>
            </div>
          )}
        </>
      ) : (
        <>
          <label className="settings-label">Версия TarnVeil для Android</label>
          <div className="settings-update-card">
            <div>
              <strong>{androidUpdate.installedVersion ? `Установлена версия ${androidUpdate.installedVersion}` : 'Проверка версии приложения'}</strong>
              <span>
                {androidUpdate.supported
                  ? 'Можно вручную проверить обновление, даже если раньше вы отказались от установки.'
                  : 'Откройте этот раздел в приложении TarnVeil на Android или Windows.'}
              </span>
            </div>
            <button
              type="button"
              className="primary small"
              disabled={androidUpdate.checking || androidUpdate.installing || !androidUpdate.supported}
              onClick={() => void onCheckAndroid()}
            >
              {androidUpdate.checking ? 'Проверяем…' : 'Проверить обновления'}
            </button>
          </div>
          {androidUpdate.installing && androidUpdate.progress && (
            <div className="settings-update-progress">
              <span>Загрузка обновления</span>
              <b>{androidUpdate.progress.percent}%</b>
            </div>
          )}
        </>
      )}
      {updateMessage && <div className="settings-hint settings-update-message">{updateMessage}</div>}

      <div className="settings-hint" style={{ marginTop: 16 }}>
        Что изменилось в этой и прошлых версиях — в разделе{' '}
        <button type="button" className="settings-linkish" onClick={onOpenAbout}>
          «Что нового»
        </button>
        .
      </div>
    </div>
  )
}

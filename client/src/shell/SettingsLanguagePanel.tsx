import LanguageSwitcher from '../i18n/LanguageSwitcher'
import { useLanguage } from '../i18n/LanguageProvider'
import { useTranslationSettings } from '../i18n/translation'
import { TRANSLATION_LANGUAGES, languageName } from '../lib/translate/languages'

// Вкладка «Язык» настроек. Вынесена из SettingsModal: панель сама читает
// настройки перевода и язык интерфейса через хуки.
export default function SettingsLanguagePanel() {
  const { language } = useLanguage()
  const translation = useTranslationSettings()

  return (
    <div className="settings-panel">
      <label className="settings-label">Язык интерфейса</label>
      <LanguageSwitcher />

      <label className="settings-label">Перевод сообщений</label>
      {!translation.supported ? (
        // Молча показывать выключенный тумблер нельзя: человек будет думать, что
        // сломалось у него. Причина в браузере, и сказать про неё надо прямо.
        <div className="settings-hint">
          Этот браузер не умеет переводить на устройстве. Перевод работает в Chrome и Edge,
          в приложении для Windows и в приложении для Android.
        </div>
      ) : (
        <>
          <div className="settings-toggles">
            <label className="toggle-row">
              <span className="toggle-text">
                <span className="toggle-title">Переводить входящие</span>
                <span className="toggle-sub">
                  Сообщения на других языках показываются на вашем; оригинал открывается по клику
                </span>
              </span>
              <input
                type="checkbox"
                className="toggle-switch"
                checked={translation.enabled}
                onChange={(e) => translation.setEnabled(e.target.checked)}
              />
            </label>
          </div>

          <label className="settings-label">Переводить на</label>
          <select
            className="settings-select"
            aria-label="Переводить на"
            value={translation.targetOverride ?? ''}
            onChange={(e) => translation.setTargetOverride(e.target.value || null)}
          >
            <option value="">Как язык интерфейса</option>
            {TRANSLATION_LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {languageName(item.code, language)}
              </option>
            ))}
          </select>
          <div className="settings-hint">
            Перевод считается на самом устройстве — текст переписки никуда не отправляется.
            Для каждой пары языков браузер один раз скачивает модель: при первом таком
            сообщении под ним появится кнопка «Перевести». Ваши собственные сообщения
            остаются как написаны: их переводит у себя тот, кто читает.
          </div>
        </>
      )}
    </div>
  )
}

import { cx } from '../lib/ui'
import { useLanguage } from './LanguageProvider'

export default function LanguageSwitcher({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { language, setLanguage, toggleLanguage } = useLanguage()
  const label = language === 'ru' ? 'Язык интерфейса' : 'Interface language'

  if (compact) {
    return (
      <button
        type="button"
        className={cx('language-switcher-compact', className)}
        aria-label={language === 'ru' ? 'Переключить на английский' : 'Switch to Russian'}
        onClick={toggleLanguage}
      >
        {language === 'ru' ? 'EN' : 'RU'}
      </button>
    )
  }

  return (
    <div className={cx('language-switcher', className)} role="group" aria-label={label}>
      <button
        type="button"
        className={language === 'ru' ? 'active' : undefined}
        aria-pressed={language === 'ru'}
        aria-label={language === 'ru' ? 'Русский язык' : 'Russian'}
        onClick={() => setLanguage('ru')}
      >
        RU
      </button>
      <button
        type="button"
        className={language === 'en' ? 'active' : undefined}
        aria-pressed={language === 'en'}
        aria-label={language === 'ru' ? 'Английский язык' : 'English'}
        onClick={() => setLanguage('en')}
      >
        EN
      </button>
    </div>
  )
}

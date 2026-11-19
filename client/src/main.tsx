import { StrictMode, type ReactNode } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { AndroidUpdateProvider } from './components/AndroidUpdatePrompt'
import { DesktopUpdateProvider } from './components/DesktopUpdatePrompt'
import { initTheme } from './lib/theme'
import { installTauriExternalLinks } from './lib/platform/externalLinks'
import { registerWebApp } from './lib/platform/pwa'
import { installStaleBuildRecovery } from './lib/platform/staleBuild'
import { ErrorBoundary } from './components/ErrorBoundary'
import NotificationWindow from './shell/NotificationWindow'
import { LanguageProvider } from './i18n/LanguageProvider'
import { TranslationProvider } from './i18n/TranslationProvider'
import './index.css'
import './design/tokens.css'
import './design/motion.css'
import './design/menu.css'
import './app/shell.css'

// Применяем сохранённую расцветку до первого рендера (без мигания дефолтного цвета)
initTheme()
// В Tauri внешние ссылки уводим в системный браузер (WebView2 сам их глотает)
installTauriExternalLinks()
// В обычном браузере TarnVeil можно установить как PWA без загрузки EXE/APK.
// Нативные оболочки не регистрируют service worker: у них собственные обновления.
registerWebApp()
// Вкладка, открытая до выката, просит уже удалённые файлы страниц — перезагружаемся
// на новую сборку, а не показываем ошибку.
installStaleBuildRecovery()

// Отдельное окно-плашка десктопной сборки живёт по адресу #/notify. Приложение там НЕ
// поднимаем: ему не нужны ни сессия, ни сокет, ни данные — оно показывает присланное и
// пересылает действия в главное окно (см. src-tauri/src/notify.rs).
const isNotificationWindow = window.location.hash.startsWith('#/notify')

const application = (
  <LanguageProvider>
    {/* Перевод сообщений читает язык интерфейса как язык по умолчанию — поэтому строго
        внутри LanguageProvider. */}
    <TranslationProvider>
      {isNotificationWindow ? (
        <ErrorBoundary>
          <NotificationWindow />
        </ErrorBoundary>
      ) : (
        <ErrorBoundary>
          <AndroidUpdateProvider>
            <DesktopUpdateProvider>
              <App />
            </DesktopUpdateProvider>
          </AndroidUpdateProvider>
        </ErrorBoundary>
      )}
    </TranslationProvider>
  </LanguageProvider>
)

// StrictMode только в разработке: он намеренно монтирует эффекты дважды и ловит
// забытые cleanup. В проде лишний проход не нужен и стоил бы второго сокета и
// повторных загрузок при каждом входе.
const tree: ReactNode = import.meta.env.DEV ? <StrictMode>{application}</StrictMode> : application

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(tree)

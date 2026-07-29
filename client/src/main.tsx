import ReactDOM from 'react-dom/client'
import App from './App'
import { AndroidUpdateProvider } from './components/AndroidUpdatePrompt'
import { DesktopUpdateProvider } from './components/DesktopUpdatePrompt'
import { initTheme } from './lib/theme'
import { installTauriExternalLinks } from './lib/externalLinks'
import { ErrorBoundary } from './components/ErrorBoundary'
import './index.css'
import './design/tokens.css'
import './design/motion.css'
import './design/menu.css'
import './app/shell.css'

// Применяем сохранённую расцветку до первого рендера (без мигания дефолтного цвета)
initTheme()
// В Tauri внешние ссылки уводим в системный браузер (WebView2 сам их глотает)
installTauriExternalLinks()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <ErrorBoundary>
    <AndroidUpdateProvider>
      <DesktopUpdateProvider>
        <App />
      </DesktopUpdateProvider>
    </AndroidUpdateProvider>
  </ErrorBoundary>,
)

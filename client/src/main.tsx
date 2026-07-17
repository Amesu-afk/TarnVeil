import ReactDOM from 'react-dom/client'
import App from './App'
import { AndroidUpdateProvider } from './components/AndroidUpdatePrompt'
import { DesktopUpdateProvider } from './components/DesktopUpdatePrompt'
import { initTheme } from './lib/theme'
import './index.css'
import './design/tokens.css'
import './design/motion.css'
import './app/shell.css'

// Применяем сохранённую расцветку до первого рендера (без мигания дефолтного цвета)
initTheme()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <AndroidUpdateProvider>
    <DesktopUpdateProvider>
      <App />
    </DesktopUpdateProvider>
  </AndroidUpdateProvider>,
)

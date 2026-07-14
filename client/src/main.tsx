import ReactDOM from 'react-dom/client'
import App from './App'
import AndroidUpdatePrompt from './components/AndroidUpdatePrompt'
import { initTheme } from './lib/theme'
import './index.css'
import './design/tokens.css'
import './app/shell.css'

// Применяем сохранённую расцветку до первого рендера (без мигания дефолтного цвета)
initTheme()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <>
    <App />
    <AndroidUpdatePrompt />
  </>,
)

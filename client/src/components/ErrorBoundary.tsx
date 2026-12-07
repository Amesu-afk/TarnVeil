import React, { Component, type ReactNode } from 'react'
import { isChunkLoadError, isReloadingForNewBuild, reloadForNewBuild } from '../lib/platform/staleBuild'

interface Props {
  children: ReactNode
  // Для границы вокруг маршрута: не занимать весь экран и не прятать навигацию.
  compact?: boolean
}

interface State {
  hasError: boolean
  error: Error | null
  // Не загрузился файл страницы — почти всегда вкладка пережила выкат (lib/platform/staleBuild.ts).
  // 'reloading' — уходим на новую сборку; 'failed' — перезагрузка уже была и не помогла.
  staleBuild: 'reloading' | 'failed' | null
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null, staleBuild: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, staleBuild: isChunkLoadError(error) ? 'reloading' : null }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    if (isChunkLoadError(error)) {
      // Обычно перезагрузку уже запустил обработчик vite:preloadError — тогда просто ждём.
      if (!isReloadingForNewBuild() && !reloadForNewBuild()) this.setState({ staleBuild: 'failed' })
      return
    }
    console.error('React ErrorBoundary caught an error:', error, errorInfo)
  }

  render() {
    if (this.state.hasError && this.state.staleBuild) {
      const failed = this.state.staleBuild === 'failed'
      return (
        <div style={{ padding: 40, background: '#181818', color: '#f2f2f2', fontFamily: 'sans-serif', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
          <h2 style={{ marginBottom: 12 }}>{failed ? 'Не удалось загрузить часть приложения' : 'Загружаем новую версию…'}</h2>
          {failed && (
            <>
              <div style={{ color: '#aaa', fontSize: 14 }}>Проверьте подключение к интернету и перезагрузите страницу.</div>
              <button
                onClick={() => window.location.reload()}
                style={{ padding: '10px 24px', background: '#5865f2', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', marginTop: 20, fontWeight: 600, fontSize: 14 }}
              >
                Перезагрузить
              </button>
            </>
          )}
        </div>
      )
    }

    if (this.state.hasError) {
      if (this.props.compact) {
        return (
          <div className="route-error" role="alert">
            <div className="route-error-title">Эта страница не открылась</div>
            <div className="route-error-text">{this.state.error?.message || 'Неизвестная ошибка'}</div>
            <button
              type="button"
              className="route-error-retry"
              onClick={() => this.setState({ hasError: false, error: null, staleBuild: null })}
            >
              Повторить
            </button>
          </div>
        )
      }
      return (
        <div style={{ padding: 40, background: '#181818', color: '#f2f2f2', fontFamily: 'sans-serif', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
          <h2 style={{ marginBottom: 16 }}>Произошла ошибка в интерфейсе</h2>
          <div style={{ background: '#262626', padding: 20, borderRadius: 8, maxWidth: 680, width: '100%', overflow: 'auto', textAlign: 'left', border: '1px solid #333' }}>
            <div style={{ color: '#ff6b6b', fontWeight: 'bold', marginBottom: 8 }}>{this.state.error?.message}</div>
            <div style={{ fontSize: 13, color: '#aaa' }}>
              Попробуйте повторить. Если ошибка повторяется — перезапустите приложение.
            </div>
            <details style={{ marginTop: 12 }}>
              <summary style={{ cursor: 'pointer', fontSize: 12, color: '#888' }}>Технические детали</summary>
              <pre style={{ fontSize: 12, color: '#aaa', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                {this.state.error?.stack}
              </pre>
            </details>
          </div>
          <button
            onClick={() => this.setState({ hasError: false, error: null, staleBuild: null })}
            style={{ padding: '10px 24px', background: '#5865f2', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', marginTop: 20, fontWeight: 600, fontSize: 14 }}
          >
            Попробовать снова
          </button>
        </div>
      )
    }

    return this.props.children
  }
}

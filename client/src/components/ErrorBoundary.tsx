import React, { Component, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('React ErrorBoundary caught an error:', error, errorInfo)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 40, background: '#181818', color: '#f2f2f2', fontFamily: 'sans-serif', minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
          <h2 style={{ marginBottom: 16 }}>Произошла ошибка в интерфейсе</h2>
          <div style={{ background: '#262626', padding: 20, borderRadius: 8, maxWidth: 680, width: '100%', overflow: 'auto', textAlign: 'left', border: '1px solid #333' }}>
            <div style={{ color: '#ff6b6b', fontWeight: 'bold', marginBottom: 8 }}>{this.state.error?.message}</div>
            <pre style={{ fontSize: 12, color: '#aaa', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {this.state.error?.stack}
            </pre>
          </div>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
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

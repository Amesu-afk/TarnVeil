import type { NativeSmartNetEndpoint } from './smartnetNativeRuntime'

interface ElectronBridge { requestPort(id: string): void; close(id: string): void }
export interface NativeSmartNetBridge { endpoint: NativeSmartNetEndpoint; dispose(): void }

export async function createNativeSmartNetBridge(): Promise<NativeSmartNetBridge | null> {
  const desktop = window as Window & { electronSmartNet?: ElectronBridge; __TAURI_INTERNALS__?: unknown; __TARNVEIL_SMARTNET_NATIVE_QA__?: boolean }
  if (desktop.electronSmartNet) {
    const api = desktop.electronSmartNet, id = crypto.randomUUID()
    return new Promise(resolve => {
      let finished = false
      const finish = (port?: MessagePort) => {
        if (finished) { port?.close(); return }
        finished = true; clearTimeout(timer); window.removeEventListener('message', listener)
        if (!port) { api.close(id); resolve(null); return }
        resolve({ endpoint: { transport: 'port', port }, dispose: () => api.close(id) })
      }
      const listener = (event: MessageEvent) => {
        if (event.source !== window || event.data?.type !== 'tarnveil-smartnet-native-bootstrap' || event.data.id !== id) return
        finish(event.data.available && event.ports.length === 1 ? event.ports[0] : undefined)
      }
      const timer = setTimeout(() => finish(), 2_000)
      window.addEventListener('message', listener)
      try { api.requestPort(id) } catch { finish() }
    })
  }
  // The installed WebView2 binary URI path is currently slower than WASM.
  // Keep it available for explicit QA; do not select it in a normal release.
  if (desktop.__TAURI_INTERNALS__ && (import.meta.env.DEV || desktop.__TARNVEIL_SMARTNET_NATIVE_QA__ === true)) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const url = await invoke<string>('smartnet_native_open')
      if (!/^http:\/\/smartnet\.localhost\/session\/[a-f0-9]{32}$/.test(url)) return null
      const token = url.split('/').at(-1)!
      return { endpoint: { transport: 'fetch', url }, dispose: () => { void invoke('smartnet_native_close', { token }).catch(() => {}) } }
    } catch { return null }
  }
  return null
}

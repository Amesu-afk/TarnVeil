import { invoke } from '@tauri-apps/api/core'
import { IS_TAURI } from './platform'

// В Tauri WebView2 target="_blank" и window.open не делают НИЧЕГО (проверено живьём):
// новых окон оболочка не создаёт и наружу сама не ходит. Зеркалим поведение Electron
// (setWindowOpenHandler → системный браузер): клики по внешним ссылкам и programmatic
// window.open отправляем в Rust-команду open_external (ShellExecute, только http/https).
// blob:- и data:-ссылки (расшифрованные вложения E2EE) не трогаем — они остаются в окне.

export function installTauriExternalLinks(): void {
  if (!IS_TAURI) return

  const openExternal = (url: string) => {
    void invoke('open_external', { url }).catch(() => {})
  }
  const isExternalWebUrl = (url: URL) =>
    (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== window.location.origin

  // capture-фаза: успеть раньше, чем WebView2 молча проглотит переход
  document.addEventListener(
    'click',
    (event) => {
      if (event.defaultPrevented) return
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!anchor) return
      let url: URL
      try {
        url = new URL(anchor.href, window.location.href)
      } catch {
        return
      }
      if (!isExternalWebUrl(url)) return
      event.preventDefault()
      openExternal(url.toString())
    },
    true
  )

  const nativeOpen = window.open.bind(window)
  window.open = (url?: string | URL, target?: string, features?: string) => {
    try {
      const parsed = new URL(String(url), window.location.href)
      if (isExternalWebUrl(parsed)) {
        openExternal(parsed.toString())
        return null
      }
    } catch {
      /* не URL — отдаём нативному open как есть */
    }
    return nativeOpen(url, target, features)
  }
}

import { IS_TAURI } from './platform'

// Системные уведомления десктопной сборки (Tauri).
//
// Здесь их рисует САМА Windows — родная скруглённая плашка с иконкой приложения. В
// браузере такого не добиться: там оформление задаёт браузер, и плашка выглядит
// чужеродно, поэтому веб-уведомления мы намеренно не показываем (см. lib/webPush).
//
// Показываем только когда приложения не видно: если человек смотрит в окно, ему
// достаточно плашки внутри приложения (shell/MessageToasts) — дублировать её
// системным уведомлением значит мешать.

let permission: 'unknown' | 'granted' | 'denied' = 'unknown'

export function desktopNotificationsAvailable(): boolean {
  return IS_TAURI
}

// Видно ли приложение прямо сейчас. hasFocus важен наравне с hidden: окно может быть
// не свёрнуто, но закрыто другим окном — плашку внутри приложения там никто не увидит.
export function appIsInFocus(): boolean {
  if (typeof document === 'undefined') return false
  return !document.hidden && document.hasFocus()
}

// Команды плагина зовём НАПРЯМУЮ, минуя его JS-обёртку. Обёртка сначала смотрит на
// window.Notification.permission — а это разрешение веб-страницы, и в WebView2 оно
// «denied» по умолчанию. Из-за этого isPermissionGranted() возвращал false, до Rust
// дело вообще не доходило и уведомления не показывались, хотя сама система их
// разрешала (та же команда напрямую отвечает true). Поймано живой проверкой.
async function ensurePermission(): Promise<boolean> {
  if (permission === 'granted') return true
  if (permission === 'denied') return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const granted =
      (await invoke<boolean>('plugin:notification|is_permission_granted')) ||
      (await invoke<string>('plugin:notification|request_permission')) === 'granted'
    // Запоминаем только ОСОЗНАННЫЙ ответ. Сбой (плагин не успел подгрузиться, оболочка
    // старая) не кэшируем: иначе одна случайная осечка отключала бы уведомления до
    // перезапуска приложения. Тоже поймано живой проверкой — именно так и вышло.
    permission = granted ? 'granted' : 'denied'
    return granted
  } catch {
    return false
  }
}

export async function showDesktopNotification(title: string, body: string): Promise<void> {
  if (!desktopNotificationsAvailable()) return
  try {
    if (!(await ensurePermission())) return
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('plugin:notification|notify', { options: { title, body } })
  } catch {
    // Уведомление — удобство: его отказ не должен ломать приём сообщения.
  }
}

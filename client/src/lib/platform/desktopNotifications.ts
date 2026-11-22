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

// Размер окна-плашки. Держим здесь, а не в Rust: содержимое рисует эта же страница,
// и высота должна совпадать с ним, иначе плашка окажется обрезанной или с пустотой.
const TOAST_WIDTH = 360
// Высота под содержимое (замерена в самом окне: 149 при тексте в одну строку) плюс
// запас на вторую строку сообщения — иначе длинный текст обрезается.
const TOAST_HEIGHT = 168
// У звонка своя раскладка: вместо поля ответа две крупные кнопки. Замерено в самом
// окне — 123; лишняя высота дала бы пустую полосу под кнопками.
const CALL_TOAST_HEIGHT = 126

export interface DesktopToast {
  kind?: 'message' | 'call'
  id: string
  userId: string
  name: string
  avatarUrl: string | null
  text: string
  // Поток лички: плашка сама ничего не шифрует, но обязана передать его главному
  // окну с каждым действием — иначе ответ на секретное сообщение уйдёт открытым.
  thread?: 'main' | 'secret'
}

/**
 * Показать СВОЮ плашку — отдельным окном поверх остальных, как в Telegram и Discord.
 * Системное уведомление остаётся запасным путём: если окно почему-то не поднялось,
 * человек всё равно узнает о сообщении.
 */
export async function showDesktopToast(toast: DesktopToast): Promise<void> {
  if (!desktopNotificationsAvailable()) return
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('notify_show', {
      payload: toast,
      width: TOAST_WIDTH,
      height: toast.kind === 'call' ? CALL_TOAST_HEIGHT : TOAST_HEIGHT,
    })
  } catch {
    await showDesktopNotification(toast.name, toast.text)
  }
}

export async function hideDesktopToast(): Promise<void> {
  if (!desktopNotificationsAvailable()) return
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('notify_hide')
  } catch {
    /* нечего прятать */
  }
}

export interface DesktopToastAction {
  action: 'reply' | 'read' | 'open' | 'accept' | 'decline'
  userId: string
  text: string
  // Каким потоком исполнять ответ/«прочитано»: приходит из данных плашки.
  thread?: 'main' | 'secret'
}

/** Подписаться на действия из плашки. Выполняет их главное окно — там сессия и ключи. */
export async function onDesktopToastAction(
  handler: (action: DesktopToastAction) => void
): Promise<() => void> {
  if (!desktopNotificationsAvailable()) return () => {}
  try {
    const { listen } = await import('@tauri-apps/api/event')
    return await listen<DesktopToastAction>('notify:action', (event) => handler(event.payload))
  } catch {
    return () => {}
  }
}

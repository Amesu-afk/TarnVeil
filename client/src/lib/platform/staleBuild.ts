// Открытая вкладка после выката.
//
// Страницы приложения грузятся лениво (app/AppRoutes.tsx), отдельными файлами с хэшем
// в имени. Выкат заменяет их новыми, и вкладка, открытая до выката, при первом переходе
// на ещё не загруженную страницу просит файл, которого больше нет. Раньше человек видел
// экран ошибки со стеком, и «Попробовать снова» не помогало: React.lazy запоминает
// неудачную загрузку. Лечится одним — перезагрузкой на новую сборку. HashRouter
// сохраняет адрес в #, так что человек окажется на той же странице.

const RELOAD_KEY = 'tarnveil:stale-build-reload-at'
// Если и после перезагрузки файл не грузится, дело не в выкате (нет сети, сломана
// сборка) — повторно не перезагружаем, иначе страница зациклится.
const RELOAD_GUARD_MS = 60_000

// Тексты у движков разные: Chromium, Firefox, Safari; плюс CSS-предзагрузка Vite.
const CHUNK_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i

let reloading = false

// Перезагрузка уже запущена — ошибку, долетевшую до ErrorBoundary следом, показывать не надо.
export function isReloadingForNewBuild(): boolean {
  return reloading
}

export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return CHUNK_ERROR.test(message)
}

// Перезагрузить страницу на новую сборку. false — перезагрузка уже была только что и не
// помогла: тогда надо показать ошибку, а не крутить страницу по кругу.
export function reloadForNewBuild(now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0)
    if (now - last < RELOAD_GUARD_MS) return false
    sessionStorage.setItem(RELOAD_KEY, String(now))
  } catch {
    // Без sessionStorage защиты от цикла нет — лучше честно показать ошибку.
    return false
  }
  reloading = true
  window.location.reload()
  return true
}

// Vite сам сообщает о неудачной загрузке ленивого модуля событием vite:preloadError.
// Ловим его раньше React: перезагрузка начнётся до того, как ошибка дойдёт до
// ErrorBoundary. Ошибку не гасим — если перезагрузки не будет, её покажет ErrorBoundary.
export function installStaleBuildRecovery(): void {
  window.addEventListener('vite:preloadError', () => {
    reloadForNewBuild()
  })
}

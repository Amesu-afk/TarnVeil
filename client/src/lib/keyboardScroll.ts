// Мобильная клавиатура и лента чата. При фокусе композера экранная клавиатура
// сжимает viewport, и последние сообщения уезжают под неё — чат выглядит
// «промотанным вверх». Доматываем ленту вниз трижды: сразу (если клавиатура уже
// открыта), после паузы (анимация появления) и по факту resize визуального
// вьюпорта — самый надёжный сигнал, но приходит не во всех WebView одинаково.
// Слушатель resize одноразовый по таймауту, чтобы не копиться от каждого фокуса.
export function scrollChatBottomOnKeyboard(container: HTMLElement | null): void {
  if (!container) return
  const scroll = () => {
    container.scrollTop = container.scrollHeight
  }
  scroll()
  setTimeout(scroll, 150)
  setTimeout(scroll, 400)
  const viewport = window.visualViewport
  if (viewport) {
    const onResize = () => scroll()
    viewport.addEventListener('resize', onResize)
    setTimeout(() => viewport.removeEventListener('resize', onResize), 1200)
  }
}

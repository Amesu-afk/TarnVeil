export interface HistoryScrollAnchor {
  container: HTMLElement
  message: HTMLElement | null
  offset: number
  scrollTop: number
  scrollHeight: number
}

// Снимок делаем перед вставкой страницы, после ожидания сети и расшифровки:
// за это время пользователь мог продолжить прокрутку.
export function captureHistoryScroll(container: HTMLElement | null): HistoryScrollAnchor | null {
  if (!container) return null
  const bounds = container.getBoundingClientRect()
  const message = Array.from(container.querySelectorAll<HTMLElement>('[data-mid], [data-group-mid]'))
    .find((row) => {
      const rect = row.getBoundingClientRect()
      return rect.bottom > bounds.top && rect.top < bounds.bottom
    }) ?? null
  return {
    container,
    message,
    offset: message ? message.getBoundingClientRect().top - bounds.top : 0,
    scrollTop: container.scrollTop,
    scrollHeight: container.scrollHeight,
  }
}

export function restoreHistoryScroll(container: HTMLElement | null, anchor: HistoryScrollAnchor | null): void {
  if (!container || !anchor || anchor.container !== container) return
  if (anchor.message && container.contains(anchor.message)) {
    const offset = anchor.message.getBoundingClientRect().top - container.getBoundingClientRect().top
    // Если scroll anchoring браузера уже удержал сообщение, поправка равна нулю.
    // Изменения ниже сообщения (например, новое входящее) не сдвигают историю.
    const delta = offset - anchor.offset
    if (Math.abs(delta) > 0.5) container.scrollTop += delta
  } else {
    // Запасной путь для пустой ленты или удалённого сообщения: исходная, а не
    // уже скорректированная браузером позиция, иначе компенсация удваивается.
    container.scrollTop = anchor.scrollTop + container.scrollHeight - anchor.scrollHeight
  }
}

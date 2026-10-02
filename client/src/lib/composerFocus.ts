// Клавиатура на мобильном не должна закрываться после отправки сообщения.
//
// Кнопка отправки — обычный <button type="submit">, и тап по ней уводит фокус с поля
// ввода. Android прячет экранную клавиатуру ровно в этот момент, поэтому после каждого
// отправленного сообщения её приходилось открывать заново — при переписке короткими
// репликами это половина действий.
//
// Лечим с двух сторон, потому что одной мало:
//
//  1. keepFocusOnMouseDown — не отдавать фокус кнопке вообще. Браузер назначает фокус
//     по mousedown (на тапе это событие совместимости, которое приходит перед click),
//     так что preventDefault там оставляет фокус в поле, а сам click не отменяет.
//     Это основной путь: клавиатура не мигает, потому что и не закрывалась.
//     При записи через Pointer Events это также сохраняет положение кнопки
//     удержания: mousedown не управляет самим жестом записи.
//
//  2. refocusComposer — подстраховка: если фокус всё же ушёл, вернуть его. Зовётся
//     СИНХРОННО из обработчика отправки, а не через requestAnimationFrame: открыть
//     клавиатуру мобильный браузер разрешает только внутри пользовательского жеста,
//     а отложенный на кадр вызов из него уже выпадает.
//
// Второй пункт нужен и сам по себе: отправить можно с клавиатуры (Enter), из пикера
// и с другой кнопки, куда правило (1) не навешено.

export function keepFocusOnMouseDown(event: { preventDefault: () => void }): void {
  event.preventDefault()
}

// Touch focus can change at pointerdown, before its compatibility mousedown.
// Preserve an open keyboard without opening one when the composer is unfocused.
export function keepComposerFocusOnPointerDown(event: { preventDefault: () => void }, textarea: HTMLTextAreaElement | null): void {
  if (textarea && document.activeElement === textarea) event.preventDefault()
}

export function refocusComposer(textarea: HTMLTextAreaElement | null): void {
  if (!textarea) return
  // Уже в фокусе — ничего не делаем: лишний focus() на некоторых WebView дёргает
  // каретку в конец и сбивает выделение.
  if (document.activeElement === textarea) return
  textarea.focus()
}

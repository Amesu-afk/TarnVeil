import { useAppData } from '../app/AppData'

// Обрыв сокета посреди сессии раньше был невидим: сообщения просто переставали
// приходить до реконнекта. Плашка говорит об этом прямо и исчезает сама.
// Сюда же попадает сбой стартовых загрузок: пустой список и потеря связи больше
// не выглядят одинаково, и есть кнопка повтора.
export default function ConnectionBanner() {
  const { socketConnected, dataReady, loadError, reload } = useAppData()
  if (loadError) {
    return (
      <div className="connection-banner" role="alert">
        <span className="connection-banner-dot" />
        {loadError}
        <button type="button" className="connection-banner-retry" onClick={reload}>
          Повторить
        </button>
      </div>
    )
  }
  if (!dataReady || socketConnected) return null
  return (
    <div className="connection-banner" role="status" aria-live="polite">
      <span className="connection-banner-dot" />
      Связь с сервером потеряна. Переподключаемся…
    </div>
  )
}

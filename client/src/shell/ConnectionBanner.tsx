import { useAppData } from '../app/AppData'

// Обрыв сокета посреди сессии раньше был невидим: сообщения просто переставали
// приходить до реконнекта. Плашка говорит об этом прямо и исчезает сама.
export default function ConnectionBanner() {
  const { socketConnected, dataReady } = useAppData()
  if (!dataReady || socketConnected) return null
  return (
    <div className="connection-banner" role="status" aria-live="polite">
      <span className="connection-banner-dot" />
      Связь с сервером потеряна. Переподключаемся…
    </div>
  )
}

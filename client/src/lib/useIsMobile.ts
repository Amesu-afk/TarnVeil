import { useEffect, useState } from 'react'

// Единый порог «мобильной» раскладки. Держим в одном месте, чтобы JS-переключение
// оболочки (AppShell) и CSS-правила (.app-root.mobile) всегда совпадали.
export const MOBILE_QUERY = '(max-width: 768px)'

// Реактивно сообщает, узкий ли сейчас экран (телефон / Capacitor / узкое окно).
// На десктопе вернёт false — старый интерфейс не меняется.
export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(
    () => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches
  )

  useEffect(() => {
    const mql = window.matchMedia(MOBILE_QUERY)
    const onChange = () => setIsMobile(mql.matches)
    onChange()
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  return isMobile
}

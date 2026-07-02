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

// Портал-цель для мобильной кнопки «Панель»: сам элемент #community-mobile-actions
// рендерит CommunityLayout (только в мобильной раскладке), а кнопку в него порталит
// дочерний раздел (CmSection/Thread) — они слушают ширину экрана НЕЗАВИСИМО друг от
// друга (два разных matchMedia-листенера). При живом сужении окна это гонка: раздел
// иногда успевает проверить DOM раньше, чем Layout пересоздал блок под мобильную
// раскладку, — кнопка не находит цель для портала и пропадает/съезжает в резервное
// место. После перезагрузки страницы гонки нет (всё монтируется с нуля по порядку),
// поэтому баг был незаметен без ресайза. Лечим повторной проверкой на следующем
// кадре — к этому моменту Layout точно успел закоммитить свою часть.
export function useMobileActionsHost(isMobile: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (!isMobile || typeof document === 'undefined') {
      setHost(null)
      return
    }
    const found = document.getElementById('community-mobile-actions')
    if (found) {
      setHost(found)
      return
    }
    const raf = requestAnimationFrame(() => {
      setHost(document.getElementById('community-mobile-actions'))
    })
    return () => cancelAnimationFrame(raf)
  }, [isMobile])

  return host
}

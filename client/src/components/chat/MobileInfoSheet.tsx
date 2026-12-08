import { useEffect, type ReactNode } from 'react'
import { Icon } from '../ui/Icon'

// Панель «Сведения» на мобильном: на узком экране правая колонка диалога не помещается
// рядом с лентой, поэтому уезжает в отдельный экран с кнопкой «назад».
// Содержимое приходит снаружи — у лички это профиль собеседника, у групп список участников.
export default function MobileInfoSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  // Панель занимает экран, но Escape должен возвращать назад, как и кнопка.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="ms-info-sheet">
      <header className="ms-info-sheet-head">
        <button className="ms-back" onClick={onClose} aria-label="Назад">
          <Icon name="chevron-left" size={22} />
        </button>
        <span>Сведения</span>
      </header>
      <div className="ms-info-sheet-body">{children}</div>
    </div>
  )
}

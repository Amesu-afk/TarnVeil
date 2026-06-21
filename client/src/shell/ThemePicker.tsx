import { useEffect, useRef, useState } from 'react'
import { Icon } from '../components/ui/Icon'
import { cx } from '../lib/ui'
import { ACCENT_THEMES, applyTheme, getThemeId } from '../lib/theme'

// Выбор акцентного цвета («расцветки») интерфейса. Кнопка-палитра + поповер со свотчами.
// btnClass — класс кнопки под окружение (icon-btn на десктопе, m-iconbtn на мобилке).
export default function ThemePicker({ btnClass = 'icon-btn' }: { btnClass?: string }) {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState(getThemeId)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onDoc(e: MouseEvent) {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  function pick(id: string) {
    applyTheme(id)
    setCurrent(id)
    setOpen(false)
  }

  return (
    <div className="theme-pick" ref={wrap}>
      <button className={btnClass} onClick={() => setOpen((o) => !o)} title="Цвет оформления" aria-label="Цвет оформления">
        <Icon name="palette" size={20} />
      </button>
      {open && (
        <div className="theme-menu">
          <div className="theme-menu-title">Цвет оформления</div>
          <div className="theme-swatches">
            {ACCENT_THEMES.map((t) => (
              <button
                key={t.id}
                className={cx('theme-swatch', current === t.id && 'active')}
                style={{ background: t.hex }}
                onClick={() => pick(t.id)}
                title={t.name}
                aria-label={t.name}
              >
                {current === t.id && <Icon name="check" size={16} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

import { useState } from 'react'
import { Icon } from '../components/ui/Icon'
import Popover from '../components/ui/Popover'
import { cx } from '../lib/ui'
import { ACCENT_THEMES, applyAccentColor, getAccentColor, applyThemeMode, getThemeMode, type ThemeMode } from '../lib/theme'

// Выбор темы и акцентного цвета. Кнопка-палитра + поповер со свотчами пресетов
// и произвольным цветом. btnClass под окружение (icon-btn на десктопе, m-iconbtn на мобилке).
export default function ThemePicker({ btnClass = 'icon-btn' }: { btnClass?: string }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const [current, setCurrent] = useState(getAccentColor)
  const [mode, setMode] = useState<ThemeMode>(getThemeMode)

  function pick(hex: string) {
    applyAccentColor(hex)
    setCurrent(hex)
  }
  function pickMode(next: ThemeMode) {
    applyThemeMode(next)
    setMode(next)
  }

  const isPreset = ACCENT_THEMES.some((t) => t.hex.toLowerCase() === current.toLowerCase())

  return (
    <div className="theme-pick">
      <button
        ref={setAnchor}
        className={btnClass}
        onClick={() => setOpen((value) => !value)}
        title="Цвет оформления"
        aria-label="Цвет оформления"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Icon name="palette" size={20} />
      </button>
      <Popover open={open} anchor={anchor} onClose={() => setOpen(false)} align="end" className="theme-menu">
        <div className="theme-menu-title">Режим</div>
        <div className="theme-mode-seg" role="group" aria-label="Режим темы">
          <button className={cx('theme-mode-opt', mode === 'light' && 'active')} onClick={() => pickMode('light')}>
            <Icon name="sun" size={16} /> Светлая
          </button>
          <button className={cx('theme-mode-opt', mode === 'dark' && 'active')} onClick={() => pickMode('dark')}>
            <Icon name="moon" size={16} /> Тёмная
          </button>
          <button className={cx('theme-mode-opt', mode === 'system' && 'active')} onClick={() => pickMode('system')}>
            <Icon name="monitor" size={16} /> Система
          </button>
        </div>
        <div className="theme-menu-title">Цвет оформления</div>
        <div className="theme-swatches">
          {ACCENT_THEMES.map((t) => (
            <button
              key={t.id}
              className={cx('theme-swatch', current.toLowerCase() === t.hex.toLowerCase() && 'active')}
              style={{ background: t.hex }}
              onClick={() => {
                pick(t.hex)
                setOpen(false)
              }}
              title={t.name}
              aria-label={t.name}
            >
              {current.toLowerCase() === t.hex.toLowerCase() && <Icon name="check" size={16} />}
            </button>
          ))}
          <label
            className={cx('theme-swatch', 'theme-swatch-custom', !isPreset && 'active')}
            style={!isPreset ? { background: current } : undefined}
            title="Свой цвет"
          >
            {!isPreset ? <Icon name="check" size={16} /> : <Icon name="plus" size={14} />}
            <input type="color" value={current} onChange={(e) => pick(e.target.value)} aria-label="Свой цвет" />
          </label>
        </div>
      </Popover>
    </div>
  )
}

import { useState, type ReactNode } from 'react'
import { cx } from '../../lib/ui'
import { Icon } from '../../components/ui/Icon'

// Двухколоночная область раздела сообщества: центр (скролл) + опц. правая панель.
// При узком окне правая колонка скрывается, и её вызывают «гамбургером» — выезжает справа.
export default function CmSection({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={cx('cmu-2col', !right && 'no-right')}>
      {right && (
        <button
          type="button"
          className="cmu-right-toggle"
          onClick={() => setOpen(true)}
          aria-label="Показать панель"
        >
          <Icon name="menu" size={18} />
        </button>
      )}
      <main className="cmu-center">{children}</main>
      {right && <aside className="cmu-right">{right}</aside>}
      {right && open && (
        <>
          <div className="cmu-right-backdrop" onClick={() => setOpen(false)} />
          <aside className="cmu-right cmu-right-drawer">
            <button
              type="button"
              className="cmu-right-close"
              onClick={() => setOpen(false)}
              aria-label="Закрыть"
            >
              <Icon name="close" size={18} />
            </button>
            {right}
          </aside>
        </>
      )}
    </div>
  )
}

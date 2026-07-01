import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../../lib/ui'
import { Icon } from '../../components/ui/Icon'
import { useIsMobile } from '../../lib/useIsMobile'

// Two-column area for a community section: center content plus optional right panel.
// On narrow screens the right panel becomes a drawer opened by a dedicated button.
export default function CmSection({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [mobileActionsHost, setMobileActionsHost] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (!isMobile || typeof document === 'undefined') {
      setMobileActionsHost(null)
      return
    }
    setMobileActionsHost(document.getElementById('community-mobile-actions'))
  }, [isMobile])

  const panelButton = right ? (
    <button
      type="button"
      className="cmu-right-toggle"
      onClick={() => setOpen(true)}
      aria-label="Показать панель"
    >
      <Icon name="menu" size={18} />
      <span>Панель</span>
    </button>
  ) : null

  return (
    <div className={cx('cmu-2col', !right && 'no-right')}>
      {right && isMobile && mobileActionsHost && panelButton ? createPortal(panelButton, mobileActionsHost) : null}

      <main className="cmu-center">
        {right && (!isMobile || !mobileActionsHost) && panelButton ? (
          <div className="cmu-mobile-tools">
            {panelButton}
          </div>
        ) : null}
        {children}
      </main>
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

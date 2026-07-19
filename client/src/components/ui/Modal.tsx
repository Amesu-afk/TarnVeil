import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

// Универсальная модалка: оверлей с затемнением, крестик, закрытие по Esc и клику вне.
export default function Modal({
  title,
  onClose,
  children,
  width,
  className,
  overlayClassName,
  portal = false,
}: {
  title?: string
  onClose: () => void
  children: ReactNode
  width?: number
  className?: string
  overlayClassName?: string
  /** Render outside a parent stacking context, e.g. above the call screen. */
  portal?: boolean
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const content = (
    <div className={`ui-modal-overlay${overlayClassName ? ` ${overlayClassName}` : ''}`} onMouseDown={onClose}>
      <div className={`ui-modal${className ? ` ${className}` : ''}`} style={width ? { width } : undefined} onMouseDown={(e) => e.stopPropagation()}>
        <button className="ui-modal-x" onClick={onClose} aria-label="Закрыть">
          <Icon name="close" size={18} />
        </button>
        {title && <div className="ui-modal-title">{title}</div>}
        {children}
      </div>
    </div>
  )

  return portal ? createPortal(content, document.body) : content
}

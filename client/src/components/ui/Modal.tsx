import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

const modalStack: HTMLElement[] = []

// Универсальная модалка: оверлей с затемнением, крестик, закрытие по Esc и клику вне.
export default function Modal({
  title,
  ariaLabel,
  onClose,
  children,
  width,
  className,
  overlayClassName,
  portal = false,
  closeOnBackdrop = true,
  showCloseButton = true,
}: {
  title?: string
  ariaLabel?: string
  onClose: () => void
  children: ReactNode
  width?: number
  className?: string
  overlayClassName?: string
  /** Render outside a parent stacking context, e.g. above the call screen. */
  portal?: boolean
  closeOnBackdrop?: boolean
  showCloseButton?: boolean
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const titleId = useId()
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    modalStack.push(dialog)
    const topmost = () => modalStack[modalStack.length - 1] === dialog
    const focusable = () => [...dialog.querySelectorAll<HTMLElement>(':is(button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"]))')]
      .filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
    const focusFirst = () => (focusable()[0] ?? dialog).focus()
    if (!dialog.contains(document.activeElement)) focusFirst()
    function onKey(e: KeyboardEvent) {
      if (!topmost()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeRef.current()
      } else if (e.key === 'Tab') {
        const items = focusable()
        const first = items[0], last = items[items.length - 1]
        if (!first || (e.shiftKey && (document.activeElement === first || document.activeElement === dialog))) {
          e.preventDefault()
          ;(last ?? dialog).focus()
        } else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
          e.preventDefault()
          ;(first ?? dialog).focus()
        }
      }
    }
    const onFocus = () => { if (topmost() && !dialog.contains(document.activeElement)) focusFirst() }
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocus)
      modalStack.splice(modalStack.indexOf(dialog), 1)
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  const content = (
    <div className={`ui-modal-overlay${overlayClassName ? ` ${overlayClassName}` : ''}`} onMouseDown={closeOnBackdrop ? onClose : undefined}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : (ariaLabel ?? 'Диалог')} tabIndex={-1} className={`ui-modal${className ? ` ${className}` : ''}`} style={width ? { width } : undefined} onMouseDown={(e) => e.stopPropagation()}>
        {showCloseButton && <button className="ui-modal-x" onClick={onClose} aria-label="Закрыть">
          <Icon name="close" size={18} />
        </button>}
        {title && <div className="ui-modal-title" id={titleId}>{title}</div>}
        {children}
      </div>
    </div>
  )

  return portal ? createPortal(content, document.body) : content
}

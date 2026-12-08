import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'
import './bottomSheet.css'

// Общая нижняя шторка: затемнение, focus trap, Escape, блокировка прокрутки фона,
// свайп вниз за ручку и aria-modal. Раньше каждая шторка собирала это по-своему
// (и часть не умела вовсе).
export default function BottomSheet({
  title,
  onClose,
  children,
  className
}: {
  title?: string
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  const sheetRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  const titleId = useId()
  const dragStart = useRef<number | null>(null)
  const [dragOffset, setDragOffset] = useState(0)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const focusable = () =>
      [...sheet.querySelectorAll<HTMLElement>(
        ':is(button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"]))'
      )].filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden')
    const focusFirst = () => (focusable()[0] ?? sheet).focus()
    if (!sheet.contains(document.activeElement)) focusFirst()
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusable()
      const first = items[0]
      const last = items[items.length - 1]
      if (!first) return
      if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      if (previous?.isConnected) previous.focus()
    }
  }, [])

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    dragStart.current = event.clientY
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragStart.current === null) return
    setDragOffset(Math.max(0, event.clientY - dragStart.current))
  }
  function onPointerUp() {
    if (dragStart.current === null) return
    const shouldClose = dragOffset > 90
    dragStart.current = null
    setDragging(false)
    setDragOffset(0)
    if (shouldClose) onClose()
  }

  return createPortal(
    <div className="ui-sheet-overlay" onMouseDown={onClose}>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : 'Панель'}
        tabIndex={-1}
        className={`ui-sheet${className ? ` ${className}` : ''}${dragging ? ' dragging' : ''}`}
        style={dragOffset ? { transform: `translateY(${dragOffset}px)` } : undefined}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div
          className="ui-sheet-grab"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <span />
        </div>
        {title && (
          <div className="ui-sheet-head">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="ui-sheet-x" onClick={onClose} aria-label="Закрыть">
              <Icon name="close" size={20} />
            </button>
          </div>
        )}
        <div className="ui-sheet-body">{children}</div>
      </div>
    </div>,
    document.body
  )
}

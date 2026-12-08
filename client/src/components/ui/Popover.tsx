import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './popover.css'

// Общий поповер: портал в body, позиция от якоря, Escape и клик вне.
// Заменяет десять самодельных меню с разной геометрией и слоями.
export default function Popover({
  open,
  anchor,
  onClose,
  children,
  className,
  align = 'start'
}: {
  open: boolean
  anchor: HTMLElement | null
  onClose: () => void
  children: ReactNode
  className?: string
  align?: 'start' | 'end'
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPosition(null)
      return
    }
    const update = () => {
      const rect = anchor.getBoundingClientRect()
      setPosition({ top: rect.bottom + 6, left: align === 'start' ? rect.left : rect.right })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, anchor, align])

  useEffect(() => {
    if (!open) return
    function onDown(event: MouseEvent) {
      const target = event.target as Node
      if (ref.current?.contains(target) || anchor?.contains(target)) return
      onClose()
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, anchor, onClose])

  // Роль (menu/listbox) вешает содержимое: поповер общий, а не только меню.
  if (!open || !anchor || !position) return null
  return createPortal(
    <div
      ref={ref}
      className={className ? `ui-popover ${className}` : 'ui-popover'}
      style={{ top: position.top, left: position.left, transform: align === 'end' ? 'translateX(-100%)' : undefined }}
    >
      {children}
    </div>,
    document.body
  )
}

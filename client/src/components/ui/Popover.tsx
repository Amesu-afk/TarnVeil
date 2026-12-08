import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './popover.css'

// Общий поповер: портал в body, позиция от якоря, Escape и клик вне.
// Заменяет десять самодельных меню с разной геометрией и слоями.
export default function Popover({
  open,
  anchor,
  point,
  onClose,
  children,
  className,
  align = 'start',
  placement = 'below'
}: {
  open: boolean
  anchor?: HTMLElement | null
  // Для контекстных меню: позиция курсора/строки вместо элемента-якоря.
  point?: { x: number; y: number } | null
  onClose: () => void
  children: ReactNode
  className?: string
  align?: 'start' | 'end'
  // 'above' — над якорем (автоподсказки композера), иначе под ним.
  placement?: 'below' | 'above'
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  // Примитивы, а не объект point: новая ссылка на каждом рендере зациклила бы эффект.
  const pointX = point?.x
  const pointY = point?.y
  useLayoutEffect(() => {
    if (!open || (!anchor && pointX === undefined)) {
      setPosition(null)
      return
    }
    const update = () => {
      if (pointX !== undefined && pointY !== undefined) {
        setPosition({ top: pointY, left: pointX })
        return
      }
      const rect = anchor!.getBoundingClientRect()
      setPosition({
        top: placement === 'above' ? rect.top - 6 : rect.bottom + 6,
        left: align === 'start' ? rect.left : rect.right
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, anchor, pointX, pointY, align, placement])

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
  if (!open || (!anchor && pointX === undefined) || !position) return null
  const transforms: string[] = []
  if (align === 'end') transforms.push('translateX(-100%)')
  if (placement === 'above') transforms.push('translateY(-100%)')
  return createPortal(
    <div
      ref={ref}
      className={className ? `ui-popover ${className}` : 'ui-popover'}
      style={{ top: position.top, left: position.left, transform: transforms.length ? transforms.join(' ') : undefined }}
    >
      {children}
    </div>,
    document.body
  )
}

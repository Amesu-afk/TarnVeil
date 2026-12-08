import type { ReactNode } from 'react'
import './badge.css'

export type BadgeTone = 'neutral' | 'brand' | 'danger' | 'success' | 'warning'

// Счётчик/метка с единой семантикой: непрочитанное, внимание, статус.
// Раньше каждый экран красил одинаковые счётчики по-своему.
export default function Badge({
  children,
  tone = 'neutral',
  className
}: {
  children: ReactNode
  tone?: BadgeTone
  className?: string
}) {
  return (
    <span className={`ui-badge ui-badge-${tone}${className ? ` ${className}` : ''}`}>{children}</span>
  )
}

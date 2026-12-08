import type { ReactNode } from 'react'
import './emptyState.css'

// Общее пустое состояние: иконка/эмодзи, заголовок, пояснение и действие.
// Раньше каждый экран собирал его своим набором классов (.fr-empty, .hm-side-empty,
// .cmq-empty, .adm-empty …) и они расходились по виду и отступам.
export default function EmptyState({
  icon,
  title,
  text,
  action,
  className
}: {
  icon?: ReactNode
  title?: string
  text?: string
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={className ? `ui-empty ${className}` : 'ui-empty'}>
      {icon && <div className="ui-empty-icon" aria-hidden="true">{icon}</div>}
      {title && <div className="ui-empty-title">{title}</div>}
      {text && <div className="ui-empty-text">{text}</div>}
      {action && <div className="ui-empty-action">{action}</div>}
    </div>
  )
}

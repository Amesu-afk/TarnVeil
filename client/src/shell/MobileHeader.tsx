import type { ReactNode } from 'react'
import { cx } from '../lib/ui'

// Шапка мобильного экрана: заголовок (+ подзаголовок) слева, действия справа.
// На мобилке нет общего верхнего навбара — у каждого экрана своя шапка.
// `large` — крупный «приветственный» заголовок (как на «Главной»).
export default function MobileHeader({
  title,
  subtitle,
  actions,
  large,
}: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  large?: boolean
}) {
  return (
    <header className={cx('m-header', large && 'm-header-lg')}>
      <div className="m-header-titles">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="m-header-actions">{actions}</div>}
    </header>
  )
}

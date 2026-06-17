import type { ReactNode } from 'react'
import { cx } from '../../lib/ui'

// Каркас страницы: до трёх колонок (левый сайдбар | центр | правая панель).
// Любой из боковых слотов можно опустить — сетка подстроится.
export default function PageShell({
  sidebar,
  children,
  right,
  className,
  centerClassName,
}: {
  sidebar?: ReactNode
  children: ReactNode
  right?: ReactNode
  className?: string
  centerClassName?: string
}) {
  return (
    <div className={cx('page-3col', !sidebar && 'no-left', !right && 'no-right', className)}>
      {sidebar && <aside className="page-sidebar">{sidebar}</aside>}
      <main className={cx('page-center', centerClassName)}>{children}</main>
      {right && <aside className="page-right">{right}</aside>}
    </div>
  )
}

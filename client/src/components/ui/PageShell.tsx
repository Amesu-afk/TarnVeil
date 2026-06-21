import { useState, type ReactNode } from 'react'
import { cx } from '../../lib/ui'
import { Icon } from './Icon'

// Каркас страницы: до трёх колонок (левый сайдбар | центр | правая панель).
// Любой из боковых слотов можно опустить — сетка подстроится.
// На узких десктоп-ширинах (769–1080px) правая панель прячется из сетки и доступна
// кнопкой-гамбургером справа сверху — выезжает оверлеем поверх контента.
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
  const [rightOpen, setRightOpen] = useState(false)
  return (
    <div className={cx('page-3col', !sidebar && 'no-left', !right && 'no-right', className)}>
      {sidebar && <aside className="page-sidebar">{sidebar}</aside>}
      <main className={cx('page-center', centerClassName)}>{children}</main>
      {right && (
        <>
          <button
            className="page-right-toggle"
            onClick={() => setRightOpen((v) => !v)}
            aria-label={rightOpen ? 'Скрыть панель' : 'Показать панель'}
          >
            <Icon name={rightOpen ? 'close' : 'menu'} size={20} />
          </button>
          {rightOpen && <div className="page-right-backdrop" onClick={() => setRightOpen(false)} />}
          <aside className={cx('page-right', rightOpen && 'open')}>{right}</aside>
        </>
      )}
    </div>
  )
}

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
  rightOpen: rightOpenProp,
  onRightOpenChange,
}: {
  sidebar?: ReactNode
  children: ReactNode
  right?: ReactNode
  className?: string
  centerClassName?: string
  // Необязательный контролируемый режим правой панели (напр. открытие по клику на аватар).
  // Без этих пропсов панель управляется своей внутренней кнопкой-гамбургером, как раньше.
  rightOpen?: boolean
  onRightOpenChange?: (open: boolean) => void
}) {
  const [rightOpenInner, setRightOpenInner] = useState(false)
  const controlled = rightOpenProp !== undefined
  const rightOpen = controlled ? rightOpenProp : rightOpenInner
  const setRightOpen = (v: boolean) => (controlled ? onRightOpenChange?.(v) : setRightOpenInner(v))
  return (
    <div className={cx('page-3col', !sidebar && 'no-left', !right && 'no-right', rightOpen && 'right-open', className)}>
      {sidebar && <aside className="page-sidebar">{sidebar}</aside>}
      <main className={cx('page-center', centerClassName)}>{children}</main>
      {right && (
        <>
          <button
            className="page-right-toggle"
            onClick={() => setRightOpen(!rightOpen)}
            aria-label={rightOpen ? 'Скрыть панель' : 'Показать панель'}
            aria-expanded={rightOpen}
          >
            <Icon name={rightOpen ? 'close' : 'menu'} size={20} />
          </button>
          {rightOpen && <div className="page-right-backdrop" onClick={() => setRightOpen(false)} />}
          {/* Внутренняя обёртка с фиксированной шириной: пока колонка раздвигается (push),
              содержимое панели не переверстывается. */}
          <aside className={cx('page-right', rightOpen && 'open')}>
            <div className="page-right-inner">{right}</div>
          </aside>
        </>
      )}
    </div>
  )
}

import type { ReactNode } from 'react'
import { cx } from '../lib/ui'
import LanguageSwitcher from '../i18n/LanguageSwitcher'

// Шапка мобильного экрана: заголовок (+ подзаголовок) слева, действия справа.
// На мобилке нет общего верхнего навбара — у каждого экрана своя шапка.
// `large` — крупный «приветственный» заголовок (как на «Главной»).
export default function MobileHeader({
  title,
  subtitle,
  actions,
  large,
}: {
  // Заголовка может не быть вовсе (например, на «Главной»): тогда в шапке остаётся
  // только ряд действий — иконки нужны на каждом экране, а приветствие нет.
  title?: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  large?: boolean
}) {
  const titles = title ? (
    <div className="m-header-titles">
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  ) : null
  const acts = (
    <div className="m-header-actions">
      <LanguageSwitcher compact className="language-switcher--mobile" />
      {actions}
    </div>
  )
  // «Большая» (приветственная) шапка: иконки сверху, заголовок отдельной строкой ниже —
  // так крупный заголовок влезает в одну строку и не тесним рядом иконок.
  // Обычные шапки — заголовок и действия в один ряд.
  return (
    <header className={cx('m-header', large && 'm-header-lg')}>
      {large ? (
        <>
          {acts}
          {titles}
        </>
      ) : (
        <>
          {titles}
          {acts}
        </>
      )}
    </header>
  )
}

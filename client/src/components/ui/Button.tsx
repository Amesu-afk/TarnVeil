import type { ButtonHTMLAttributes, ReactNode } from 'react'
import './button.css'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

// Базовые кнопки дизайн-системы. Пока не заменяют все легаси-классы,
// но новым экранам и диалогам дают один набор вариантов.
export default function Button({
  variant = 'secondary',
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; children: ReactNode }) {
  return (
    <button
      type="button"
      {...rest}
      className={`ui-btn ui-btn-${variant}${className ? ` ${className}` : ''}`}
    >
      {children}
    </button>
  )
}

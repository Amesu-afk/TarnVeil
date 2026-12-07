import './skeleton.css'

// Заглушка загрузки вместо текста «Загрузка…»: контент появляется на месте,
// без скачка раскладки. Размеры задаются в px (число) или CSS-строкой.
export default function Skeleton({
  width,
  height = 14,
  radius,
  className
}: {
  width?: number | string
  height?: number | string
  radius?: number | string
  className?: string
}) {
  return (
    <span
      className={className ? `ui-skeleton ${className}` : 'ui-skeleton'}
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
  )
}

import { fileUrl } from '../../lib/api'
import { avatarColor, initial, cx } from '../../lib/ui'

// Переиспользуемый аватар: цветная буква по хэшу имени или картинка,
// со скруглением «как у Discord» (квадрат с большими углами) и опц. точкой онлайна.
export default function Avatar({
  name = '?',
  url,
  size = 40,
  square = true,
  online,
  className,
  style: extraStyle,
}: {
  name?: string | null
  url?: string | null
  size?: number
  square?: boolean
  online?: boolean
  className?: string
  style?: React.CSSProperties
}) {
  const safeName = name || '?'
  const radius = square ? Math.round(size * 0.32) : Math.round(size / 2)
  return (
    <span
      className={cx('ui-avatar', className)}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        fontSize: Math.round(size * 0.42),
        background: url ? undefined : avatarColor(safeName),
        ...extraStyle,
      }}
    >
      {url ? <img src={fileUrl(url)} alt="" /> : initial(safeName)}
      {online !== undefined && <i className={cx('ui-av-dot', online ? 'on' : 'off')} />}
    </span>
  )
}

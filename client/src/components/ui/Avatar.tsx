import { fileUrl } from '../../lib/net/api'
import { avatarColor, initial, cx } from '../../lib/ui'

// Переиспользуемый аватар: цветная буква по хэшу имени или картинка,
// круглый по умолчанию, с опц. точкой онлайна.
//
// Круг, а не «квадрат с большими углами как у Discord»: редактор аватара
// (.avatar-crop-preview) показывает и обрезает строго по кругу — и для профиля,
// и для сообщества. Пока здесь стоял квадрат, приложение обещало одну форму, а
// рисовало другую, и картинка с прозрачным фоном читалась кружком с пустыми углами.
// Форму квадрата повторяли обёртки в shell.css (.profile-avatar-button,
// .expandable-avatar-button, кольца .incall-avatar-wrap) — менять только вместе с ними.
export default function Avatar({
  name = '?',
  url,
  size = 40,
  square = false,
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

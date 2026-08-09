import { Icon } from '../ui/Icon'
import { renderPreview } from '../../lib/format'
import { attachmentPreview } from '../../lib/messagePreview'
import type { Conversation } from '../../app/AppData'

// Строка «что было последним» в диалоге — одна на все списки: сайдбар сообщений,
// главная, мобильные экраны, колокольчик, панель звонка. Раньше это выражение было
// скопировано в шесть мест, и новая разновидность записи (пропущенный звонок) чинилась
// бы шесть раз — с неизбежным «а тут забыли».
export default function ConversationPreview({ convo }: { convo: Conversation }) {
  // У системной отметки содержимого нет вовсе — подпись рисуем сами.
  if (convo.lastKind === 'missed_call') {
    return (
      <span className="convo-missed">
        <Icon name="phone" size={13} /> Пропущенный звонок
      </span>
    )
  }
  if (convo.lastContent) return <>{renderPreview(convo.lastContent, convo.user.id)}</>
  return (
    <>
      {attachmentPreview({
        attachmentUrl: convo.lastAttachmentUrl,
        attachmentName: convo.lastAttachmentName,
        attachmentType: convo.lastAttachmentType,
      }) || '—'}
    </>
  )
}

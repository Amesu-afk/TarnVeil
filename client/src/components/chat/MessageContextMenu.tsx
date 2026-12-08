import { Icon } from '../ui/Icon'
import Popover from '../ui/Popover'
import EmojiImg from '../EmojiImg'
import { QUICK_REACTIONS } from '../../lib/reactions'
import { copyText } from '../../lib/ui'

// Минимальный срез сообщения, нужный меню. DMMessage и GroupDmMessage его
// удовлетворяют, поэтому один компонент работает в личке, группе и звонке.
export interface MessageContextMenuMessage {
  id: string
  content: string
  senderId: string
  pinned?: boolean
  reactions?: ReadonlyArray<{ emoji: string; mine?: boolean }>
}

export interface MessageContextMenuProps<M extends MessageContextMenuMessage> {
  message: M
  point: { x: number; y: number }
  meId: string
  onClose: () => void
  onToggleReaction: (message: M, emoji: string) => unknown
  onReply: (message: M) => void
  onTogglePin: (message: M) => unknown
  onDelete: (message: M) => unknown
  onCopy?: (content: string) => unknown
  onEdit?: (message: M) => void
  onSelect?: (message: M) => void
  // По умолчанию удаление доступно только автору; личка передаёт true —
  // там пункт виден всегда, а доступность решает обработчик удаления.
  canDelete?: boolean
  className?: string
  ariaLabel?: string
}

// Контекстное меню сообщения: быстрые реакции, копирование, ответ, правка,
// закрепление и удаление. Общее для лички, группового чата и чата звонка —
// раньше каждая копия жила в своём экране и расходилась.
export default function MessageContextMenu<M extends MessageContextMenuMessage>({
  message,
  point,
  meId,
  onClose,
  onToggleReaction,
  onReply,
  onTogglePin,
  onDelete,
  onCopy,
  onEdit,
  onSelect,
  canDelete,
  className,
  ariaLabel
}: MessageContextMenuProps<M>) {
  const own = message.senderId === meId

  // Все действия сначала закрывают меню: обработчики у экранов закрывают его
  // и сами, повторное закрытие безвредно.
  const act = (run: () => unknown) => () => {
    onClose()
    void run()
  }

  return (
    <Popover open point={point} onClose={onClose} className="bare">
      <div className={`ms-ctx${className ? ` ${className}` : ''}`} role="menu" aria-label={ariaLabel}>
        <div className="ms-ctx-reactions" aria-label="Быстрые реакции">
          {QUICK_REACTIONS.map((emoji) => (
            <button
              type="button"
              className={message.reactions?.some((reaction) => reaction.emoji === emoji && reaction.mine) ? 'mine' : ''}
              key={emoji}
              title={`Реакция ${emoji}`}
              onClick={act(() => onToggleReaction(message, emoji))}
            >
              <EmojiImg em={emoji} />
            </button>
          ))}
        </div>
        <div className="ms-ctx-divider" />
        {!!message.content && (
          <button type="button" onClick={act(() => (onCopy ?? copyText)(message.content))}>
            <Icon name="copy" size={16} /> Копировать
          </button>
        )}
        <button type="button" onClick={act(() => onReply(message))}>
          <Icon name="reply" size={16} /> Ответить
        </button>
        {onSelect && (
          <button type="button" onClick={act(() => onSelect(message))}>
            <Icon name="check-double" size={16} /> Выбрать
          </button>
        )}
        {own && !!message.content && onEdit && (
          <button type="button" onClick={act(() => onEdit(message))}>
            <Icon name="edit" size={16} /> Изменить
          </button>
        )}
        <button type="button" onClick={act(() => onTogglePin(message))}>
          <Icon name="pin" size={16} /> {message.pinned ? 'Открепить' : 'Закрепить'}
        </button>
        {(canDelete ?? own) && (
          <button type="button" className="danger" onClick={act(() => onDelete(message))}>
            <Icon name="trash" size={16} /> Удалить
          </button>
        )}
      </div>
    </Popover>
  )
}

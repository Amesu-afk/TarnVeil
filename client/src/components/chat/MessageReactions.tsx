import EmojiImg from '../EmojiImg'
import { cx } from '../../lib/ui'
import type { DMReactionSummary } from '../../app/AppData'

// Строка реакций под пузырём сообщения. Общая для лички и групп: сводку счётчиков
// обе стороны получают из одного серверного summarizeReactions, так что и рисовать
// её должно одно место.
export default function MessageReactions({
  reactions,
  onToggle
}: {
  reactions: DMReactionSummary[] | undefined
  onToggle: (emoji: string) => void
}) {
  if (!reactions?.length) return null
  return (
    <div className="ms-reactions" aria-label="Реакции на сообщение">
      {reactions.map((reaction) => (
        <button
          type="button"
          className={cx('ms-reaction', reaction.mine && 'mine')}
          key={reaction.emoji}
          title={reaction.mine ? 'Убрать реакцию' : 'Добавить реакцию'}
          onClick={() => onToggle(reaction.emoji)}
        >
          <EmojiImg em={reaction.emoji} />
          <b>{reaction.count}</b>
        </button>
      ))}
    </div>
  )
}

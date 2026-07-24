import { Icon } from '../ui/Icon'

// Полоска над полем ввода: «редактирование» либо «ответ для …». Одна на личку и группы —
// раньше эта разметка была выписана в обеих страницах, и подсказки расходились
// (в личке у крестика был title, в группах нет).
//
// Само СОДЕРЖИМОЕ ответа страницы считают сами: превью в группах различает голосовые
// сообщения, а в личке — нет (см. lib/dmMessages и lib/groupDmMessages), поэтому сюда
// приходит уже готовая строка.
export default function ComposerBanner({
  editing,
  editError,
  reply,
  onCancelEdit,
  onCancelReply
}: {
  editing: boolean
  editError: string
  reply: { name: string; preview: string } | null
  onCancelEdit: () => void
  onCancelReply: () => void
}) {
  if (editing) {
    return (
      <div className="ms-replying editing">
        <Icon name="edit" size={17} />
        <div>
          <strong>Редактирование сообщения</strong>
          <span className={editError ? 'error' : undefined}>
            {editError || 'Enter — сохранить, Esc — отменить'}
          </span>
        </div>
        <button type="button" title="Отменить редактирование" aria-label="Отменить редактирование" onClick={onCancelEdit}>
          <Icon name="close" size={16} />
        </button>
      </div>
    )
  }
  if (!reply) return null
  return (
    <div className="ms-replying">
      <Icon name="reply" size={17} />
      <div>
        <strong>Ответ для {reply.name}</strong>
        <span>{reply.preview}</span>
      </div>
      <button type="button" title="Отменить ответ" aria-label="Отменить ответ" onClick={onCancelReply}>
        <Icon name="close" size={16} />
      </button>
    </div>
  )
}

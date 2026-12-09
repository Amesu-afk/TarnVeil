import { Icon } from '../ui/Icon'
import { formatSize } from '../../lib/format'

export interface ComposerAttachmentItem {
  key: string
  // URL миниатюры картинки; null — не картинка, показываем иконку ссылки.
  imageSrc: string | null
  name: string
  size: number
}

// Список выбранных вложений композера, строка загрузки и подписи ошибок.
// Общий для лички и группы: раньше разметка дублировалась с расхождениями
// (превью локального файла в личке против серверного URL в группе — это
// остаётся у вызывающих в imageSrc, а список и ошибки здесь одни).
// suppressed прячет список и загрузку при редактировании сообщения.
export default function ComposerAttachments({
  items,
  uploading,
  uploadError,
  sendError,
  suppressed = false,
  removeDisabled = false,
  onRemove
}: {
  items: ComposerAttachmentItem[]
  uploading: boolean
  uploadError?: string
  sendError?: string
  suppressed?: boolean
  removeDisabled?: boolean
  onRemove: (index: number) => void
}) {
  return (
    <>
      {!suppressed && items.length > 0 && (
        <div className="ms-attach-list" aria-label="Выбранные файлы">
          {items.map((item, index) => (
            <div className="ms-attach" key={item.key}>
              {item.imageSrc ? (
                // Картинка: в личке это может быть локальный blob-превью, а не серверный URL.
                <img className="ms-attach-thumb" src={item.imageSrc} alt="" />
              ) : (
                <Icon name="link" size={16} />
              )}
              <span className="ms-attach-name">{item.name}</span>
              <span className="ms-attach-size">{formatSize(item.size)}</span>
              <button
                type="button"
                className="ms-attach-x"
                title="Убрать"
                aria-label={`Убрать ${item.name}`}
                disabled={removeDisabled}
                onClick={() => onRemove(index)}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {!suppressed && uploading && (
        <div className="ms-attach"><span className="ms-attach-load">Загрузка файлов…</span></div>
      )}
      {!suppressed && uploadError && <div className="ms-attach-err">{uploadError}</div>}
      {sendError && <div className="ms-attach-err">{sendError}</div>}
    </>
  )
}

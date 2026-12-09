import type { ChangeEvent, KeyboardEvent, ReactNode, RefObject } from 'react'
import { Icon } from '../ui/Icon'
import { cx } from '../../lib/ui'

// Поле ввода композера с кнопкой пикера: textarea и эмодзи-кнопка общие у
// лички и группы, а обработчики (typing-уведомления, Enter/Esc, фокус на
// мобилке) остаются у вызывающих композеров и приходят пропсами. В children
// вызывающий кладёт свои оверлеи поля (у лички — индикаторы мобильной записи).
export default function ComposerTextField({
  textareaRef,
  text,
  placeholder,
  maxLength,
  disabled = false,
  multiline = false,
  emojiDisabled = false,
  onChange,
  onKeyDown,
  onFocus,
  onPointerDown,
  onEmojiClick,
  children
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>
  text: string
  placeholder: string
  maxLength?: number
  disabled?: boolean
  multiline?: boolean
  emojiDisabled?: boolean
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  onFocus?: () => void
  onPointerDown?: () => void
  onEmojiClick: () => void
  children?: ReactNode
}) {
  return (
    <div className={cx('ms-comp-field', multiline && 'multiline')}>
      <textarea
        ref={textareaRef}
        value={text}
        rows={1}
        maxLength={maxLength}
        disabled={disabled}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onPointerDown={onPointerDown}
        placeholder={placeholder}
      />
      <button
        type="button"
        className="ms-comp-emoji"
        title="Эмодзи, GIF и стикеры"
        data-picker-toggle
        disabled={emojiDisabled}
        onClick={onEmojiClick}
      >
        <Icon name="smile" size={20} />
      </button>
      {children}
    </div>
  )
}

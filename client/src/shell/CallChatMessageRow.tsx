import type { MouseEvent } from 'react'
import Avatar from '../components/ui/Avatar'
import { Icon } from '../components/ui/Icon'
import MessageReactions from '../components/chat/MessageReactions'
import MessageText from '../components/chat/MessageText'
import ReplyQuote from '../components/chat/ReplyQuote'
import DmAttachmentView from '../components/DmAttachmentView'
import { cx } from '../lib/ui'
import { formatTime, isEmojiOnly, isGifOnly, isStickerOnly, renderContent } from '../lib/format'
import { replyPreviewText } from '../lib/dmMessages'
import { isVisualAttachment } from '../lib/messagePreview'
import { isVideoCircle } from '../lib/videoCircle'
import type { DMMessage, PersonUser } from '../app/AppData'

export interface CallChatMessageRowProps {
  message: DMMessage
  meId: string
  peer: PersonUser
  nameOf: (user: { username: string; displayName?: string | null }) => string
  ownAvatarUrl?: string | null
  token?: string
  copyLabel: string | null
  onCopyAction: () => void
  onShowCopyAction: (event: MouseEvent<HTMLDivElement>, message: DMMessage) => void
  onReplyDoubleClick: (event: MouseEvent<HTMLDivElement>, message: DMMessage) => void
  onOpenMenu: (event: MouseEvent<HTMLDivElement>, message: DMMessage) => void
  onOpenMenuFromButton: (event: MouseEvent<HTMLButtonElement>, message: DMMessage) => void
  onToggleReaction: (message: DMMessage, emoji: string) => void
  onScrollToMessage: (id: string) => void
}

// Строка сообщения в чате звонка: аватар, пузырь с текстом/вложением, цитатой
// ответа, реакциями и подвалом со временем и статусом отправки. Пропущенный
// звонок — центрированная системная плашка без пузыря и действий. Вынесена из
// CallChatPanel презентационным компонентом по образцу DmComposer/DmInfoPanel:
// загрузка, сокет, меню, реакции и поиск остаются в панели и приходят пропсами.
export default function CallChatMessageRow({
  message,
  meId,
  peer,
  nameOf,
  ownAvatarUrl,
  token,
  copyLabel,
  onCopyAction,
  onShowCopyAction,
  onReplyDoubleClick,
  onOpenMenu,
  onOpenMenuFromButton,
  onToggleReaction,
  onScrollToMessage
}: CallChatMessageRowProps) {
  const mine = message.senderId === meId
  const senderName = mine ? 'Вы' : (message.sender?.displayName || message.sender?.username || nameOf(peer))
  const senderAvatar = mine ? ownAvatarUrl : (message.sender?.avatarUrl ?? peer.avatarUrl)

  // Пропущенный звонок — событие в переписке, а не пустое сообщение. Обычная
  // страница лички рисует его той же центрированной системной плашкой; держим
  // чат в звонке согласованным и не показываем действий сообщения для события.
  if (message.kind === 'missed_call') {
    return (
      <div className="ms-system" data-call-message-id={message.id}>
        <Icon name="phone" size={14} className="ms-system-ic" />
        <span>{mine ? 'Вы звонили — не дозвонились' : 'Пропущенный звонок'}</span>
        <span className="ms-system-time">{formatTime(message.createdAt)}</span>
      </div>
    )
  }

  // Пузырь вокруг картинки/видео: от него остаётся только тонкая обводка, как
  // в обычной переписке (плотная заливка вокруг снимка читается второй рамкой),
  // а у кружка нет и её. Ровно те же условия, что на странице лички.
  const circleOnly =
    !message.deletedAt &&
    !message.replyTo &&
    !message.content &&
    isVideoCircle(message.attachmentName, message.attachmentType || '')
  const slim = !message.deletedAt && !circleOnly && isVisualAttachment(message)
  // Одна гифка/стикер или одни эмодзи — тоже без плотного пузыря: вокруг картинки
  // он читается цветной рамкой, а крупные эмодзи в нём выглядят наклейкой.
  const bare = !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content
  const mediaOnly = bare && isGifOnly(message.content)
  const stickerOnly = bare && isStickerOnly(message.content)
  const emojiOnly = bare && isEmojiOnly(message.content)

  // Время, «изменено», закрепление и состояние отправки. Без реакций плашка
  // прижата к правому краю последней строки текста (float). С реакциями она
  // переезжает в общий подвал пузыря: реакции слева, время справа.
  const foot = (
    <div className="cs-chat-msg-foot">
      {message.editedAt && !message.deletedAt && <small className="cs-chat-edited">изменено</small>}
      {message.pinned && <Icon name="pin" size={11} />}
      <span className="cs-chat-msg-time">{formatTime(message.createdAt)}</span>
      {/* Состояние отправки своими же значками, что и в переписке: часы —
          уходит, галочка — доставлено, две — прочитано. Словами «отправка…»
          подпись растягивалась вдвое и не влезала плашкой поверх снимка. */}
      {mine &&
        (message.delivery === 'error' ? (
          <span className="cs-chat-msg-status error">ошибка</span>
        ) : message.delivery === 'sending' ? (
          <span className="ms-delivery sending" title="Отправляется">
            <Icon name="clock" size={13} />
          </span>
        ) : message.delivery === 'read' ? (
          <span className="ms-delivery read" title="Прочитано">
            <Icon name="check-double" size={15} />
          </span>
        ) : (
          <span className="ms-delivery" title="Доставлено">
            <Icon name="check" size={14} />
          </span>
        ))}
    </div>
  )
  const reactions = !message.deletedAt && message.reactions?.length ? message.reactions : undefined

  return (
    <div
      className={cx('cs-chat-msg-row', mine && 'mine', message.pinned && 'pinned')}
      data-call-message-id={message.id}
    >
      <div className="cs-chat-msg-av">
        <Avatar name={senderName} url={senderAvatar} size={36} />
      </div>
      <div className="cs-chat-msg-col">
        {/* Ни имени автора, ни отдельной строки над пузырём: в личке собеседников
            двое, их различает аватар, а время и состояние отправки ушли внутрь
            пузыря — в низкой панели звонка каждая строка на счету. */}
        {copyLabel && (
          <button
            type="button"
            className="cs-chat-copy-action"
            onClick={() => void onCopyAction()}
          >
            <Icon name="copy" size={14} />
            {copyLabel}
          </button>
        )}
        <div
          className={cx(
            'cs-chat-bubble',
            message.deletedAt && 'deleted',
            slim && 'slim',
            circleOnly && 'circle',
            mediaOnly && 'media-only',
            stickerOnly && 'sticker-only',
            emojiOnly && 'emoji-only'
          )}
          onClickCapture={(event) => onShowCopyAction(event, message)}
          onDoubleClick={(event) => onReplyDoubleClick(event, message)}
          onContextMenu={(event) => onOpenMenu(event, message)}
        >
          {message.deletedAt ? (
            <i>Сообщение удалено</i>
          ) : (
            <>
              {message.replyTo && (
                <ReplyQuote
                  name={
                    message.replyTo.sender
                      ? nameOf(message.replyTo.sender)
                      : message.replyTo.senderId === meId
                        ? 'Вы'
                        : nameOf(peer)
                  }
                  preview={replyPreviewText(message.replyTo)}
                  onClick={() => onScrollToMessage(message.replyTo!.id)}
                />
              )}
              {message.content && (
                <MessageText
                  text={message.content}
                  own={mine}
                  render={(value) => renderContent(value, undefined, undefined, undefined, undefined, message.encrypted ? undefined : token)}
                />
              )}
              {message.attachmentUrl && (
                <DmAttachmentView
                  url={message.attachmentUrl}
                  fileKey={message.fileKey}
                  mimeType={message.attachmentType || ''}
                  name={message.attachmentName || 'файл'}
                />
              )}
            </>
          )}
          {reactions ? (
            <div className="cs-chat-msg-bottom">
              <MessageReactions
                reactions={reactions}
                onToggle={(emoji) => void onToggleReaction(message, emoji)}
              />
              {foot}
            </div>
          ) : (
            foot
          )}
        </div>
      </div>
      {!message.deletedAt && message.delivery !== 'sending' && message.delivery !== 'error' && (
        <button
          type="button"
          className="ms-message-more cs-chat-message-more"
          aria-label="Действия сообщения"
          onClick={(event) => onOpenMenuFromButton(event, message)}
        >
          ⋯
        </button>
      )}
    </div>
  )
}

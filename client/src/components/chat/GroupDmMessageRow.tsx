import type { MouseEvent } from 'react'
import { ProfileAvatar, ProfileName } from '../ui/UserProfile'
import ChatImage from '../ui/ChatImage'
import VoiceMessage from '../VoiceMessage'
import { Icon } from '../ui/Icon'
import MessageReactions from './MessageReactions'
import MessageText from './MessageText'
import ReplyQuote from './ReplyQuote'
import { cx } from '../../lib/ui'
import { formatTime, isEmojiOnly, isGifOnly, isStickerOnly, renderContent } from '../../lib/format'
import { replyPreviewText } from '../../lib/groupDmMessages'
import { isVisualAttachment } from '../../lib/messagePreview'
import { fileUrl } from '../../lib/net/api'
import { downloadFile } from '../../lib/download'
import type { GroupDmMessage } from '../../app/AppData'

export interface GroupDmMessageRowProps {
  message: GroupDmMessage
  meId: string
  senderOnline: boolean
  membersMap: Map<string, { username: string; displayName?: string | null }>
  nameOf: (user: { username: string; displayName?: string | null }) => string
  token?: string
  copyLabel: string | null
  onCopyAction: () => void
  onShowCopyAction: (event: MouseEvent<HTMLElement>, message: GroupDmMessage) => void
  onOpenMenu: (event: MouseEvent<HTMLElement>, message: GroupDmMessage) => void
  onReplyDoubleClick: (event: MouseEvent<HTMLDivElement>, message: GroupDmMessage) => void
  onOpenMenuFromButton: (event: MouseEvent<HTMLButtonElement>, message: GroupDmMessage) => void
  onToggleReaction: (message: GroupDmMessage, emoji: string) => void
  onScrollToMessage: (id: string) => void
}

// Строка сообщения групповой лички в ленте: аватар и имя автора чужих
// сообщений, пузырь с текстом/вложением, цитатой ответа, реакциями и
// подвалом со временем. Вынесена из GroupDmPage презентационным компонентом
// по образцу DmMessageRow: меню, реакции, повторы и прокрутка остаются
// в странице и приходят колбэками.
export default function GroupDmMessageRow({
  message,
  meId,
  senderOnline,
  membersMap,
  nameOf,
  token,
  copyLabel,
  onCopyAction,
  onShowCopyAction,
  onOpenMenu,
  onReplyDoubleClick,
  onOpenMenuFromButton,
  onToggleReaction,
  onScrollToMessage
}: GroupDmMessageRowProps) {
  const own = message.senderId === meId
  const image = message.attachmentUrl && (message.attachmentType || '').startsWith('image')
  const audio = message.attachmentUrl && (message.attachmentType || '').startsWith('audio')
  // Время и состояние отправки. Без реакций стоят прямо в строке текста; когда реакции
  // есть — переезжают в подвал пузыря, чтобы реакции и время делили одну строку.
  const meta = (
    <>
      <span className="gdm-time">{formatTime(message.createdAt)}</span>
      {own && message.delivery === 'sending' && <Icon name="clock" size={12} />}
      {own && message.delivery === 'error' && <Icon name="retry" size={12} />}
    </>
  )
  // Реакции — внутри пузыря, а не отдельной пилюлей под ним.
  const reactions = !message.deletedAt && message.reactions?.length ? message.reactions : undefined

  return (
    <div className={cx('gdm-row', own && 'own', message.pinned && 'pinned')} data-group-mid={message.id}>
      {!own && <ProfileAvatar user={message.sender} size={32} online={senderOnline} />}
      {own && !message.deletedAt && message.delivery !== 'sending' && message.delivery !== 'error' && (
        <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => onOpenMenuFromButton(event, message)}>⋯</button>
      )}
      <div className="gdm-message">
        {!own && <ProfileName user={message.sender} className="gdm-author" />}
        {copyLabel && (
          <button
            type="button"
            className="ms-copy-action"
            onClick={() => void onCopyAction()}
          >
            <Icon name="copy" size={14} />
            {copyLabel}
          </button>
        )}
        <div
          className={cx(
            'gdm-bubble',
            message.deletedAt && 'deleted',
            !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content && isGifOnly(message.content) && 'media-only',
            // Стикер компактнее гифки — пузырь не растягивается на мобильную ширину
            !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content && isStickerOnly(message.content) && 'sticker-only',
            !message.deletedAt && !message.attachmentUrl && !message.replyTo && !!message.content && isEmojiOnly(message.content) && 'emoji-only',
            // Картинка/видео — от пузыря только тонкий контур (как в личке)
            !message.deletedAt && isVisualAttachment(message) && 'slim'
          )}
          onClick={(event) => onOpenMenu(event, message)}
          onMouseUp={(event) => onShowCopyAction(event, message)}
          onDoubleClick={(event) => onReplyDoubleClick(event, message)}
          onContextMenu={(event) => onOpenMenu(event, message)}
        >
          {!message.deletedAt && message.replyTo && (
            <ReplyQuote
              name={nameOf(message.replyTo.sender)}
              preview={replyPreviewText(message.replyTo)}
              onClick={() => onScrollToMessage(message.replyTo!.id)}
            />
          )}
          {message.deletedAt ? (
            <span className="ms-deleted-text">Сообщение удалено</span>
          ) : (
            <>
              {message.content && (
                <MessageText
                  text={message.content}
                  own={own}
                  render={(value) => renderContent(value, membersMap, undefined, undefined, undefined, token)}
                />
              )}
              {message.attachmentUrl && (image ? (
                <ChatImage src={fileUrl(message.attachmentUrl)} alt={message.attachmentName || 'Изображение'} />
              ) : audio ? (
                <VoiceMessage src={fileUrl(message.attachmentUrl)} />
              ) : (
                <a
                  className="ms-file"
                  href={fileUrl(message.attachmentUrl)}
                  download={message.attachmentName || 'файл'}
                  target="_blank"
                  rel="noreferrer"
                  title={`Скачать ${message.attachmentName || 'файл'}`}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    void downloadFile(fileUrl(message.attachmentUrl!), message.attachmentName || 'файл')
                  }}
                  onMouseUp={(event) => event.stopPropagation()}
                >
                  <Icon name="download" size={15} /> {message.attachmentName || 'файл'}
                </a>
              ))}
            </>
          )}
          {message.editedAt && !message.deletedAt && <span className="ms-edited">изменено</span>}
          {message.pinned && !message.deletedAt && <span className="gdm-pinned" title="Закреплено"><Icon name="pin" size={11} /></span>}
          {reactions ? (
            <div className="gdm-bubble-foot">
              <MessageReactions
                reactions={reactions}
                onToggle={(emoji) => void onToggleReaction(message, emoji)}
              />
              {meta}
            </div>
          ) : (
            meta
          )}
        </div>
      </div>
      {!own && !message.deletedAt && message.delivery !== 'sending' && message.delivery !== 'error' && (
        <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => onOpenMenuFromButton(event, message)}>⋯</button>
      )}
    </div>
  )
}

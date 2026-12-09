import type { MouseEvent, TouchEvent } from 'react'
import MessageReactions from './MessageReactions'
import MessageText from './MessageText'
import ReplyQuote from './ReplyQuote'
import InviteCard from './InviteCard'
import DmAttachmentView from '../DmAttachmentView'
import { Icon } from '../ui/Icon'
import { cx } from '../../lib/ui'
import { formatTime, isEmojiOnly, isGifOnly, isStickerOnly, renderContent } from '../../lib/format'
import { findInviteInText } from '../../lib/inviteLink'
import { isVisualAttachment } from '../../lib/messagePreview'
import { isVideoCircle } from '../../lib/videoCircle'
import { replyPreviewText } from '../../lib/dmMessages'
import { highlight } from '../../lib/highlight'
import type { DMMessage } from '../../app/AppData'

export interface DmMessageRowProps {
  message: DMMessage
  meId: string
  isDeleting: boolean
  selectMode: boolean
  selected: boolean
  // Нормализованный поисковый запрос страницы (trim + lowercase): по нему строка
  // решает, подсвечивать ли совпадения, и не показывает карточку приглашения.
  searchQuery: string
  membersMap: Map<string, { username: string; displayName?: string | null }>
  nameOf: (user: { username: string; displayName?: string | null }) => string
  thread: 'main' | 'secret'
  token?: string
  copyLabel: string | null
  isMobile: boolean
  onToggleSelect: (id: string) => void
  onRetry: (message: DMMessage) => void
  onToggleReaction: (message: DMMessage, emoji: string) => void
  onScrollToMessage: (id: string) => void
  onCopyAction: () => void
  onShowCopyAction: (event: MouseEvent<HTMLElement>, message: DMMessage) => void
  onReplyDoubleClick: (event: MouseEvent<HTMLDivElement>, message: DMMessage) => void
  onOpenMenu: (event: MouseEvent<HTMLDivElement>, message: DMMessage) => void
  onOpenMenuFromButton: (event: MouseEvent<HTMLButtonElement>, message: DMMessage) => void
  onRowClick: (message: DMMessage) => void
  onTouchEnd: (event: TouchEvent<HTMLDivElement>, message: DMMessage) => void
  onCallPeer: () => void
}

// Строка сообщения лички в ленте: пузырь с текстом/вложением, цитатой ответа,
// реакциями, временем и плашками доставки. Пропущенный звонок рисуется системной
// строкой без пузыря. Вынесена из DmPage презентационным компонентом по образцу
// DmComposer/DmInfoPanel: выбор, меню, повтор отправки, реакции и прокрутка
// остаются в странице и приходят колбэками; здесь только отрисовка.
export default function DmMessageRow({
  message,
  meId,
  isDeleting,
  selectMode,
  selected,
  searchQuery,
  membersMap,
  nameOf,
  thread,
  token,
  copyLabel,
  isMobile,
  onToggleSelect,
  onRetry,
  onToggleReaction,
  onScrollToMessage,
  onCopyAction,
  onShowCopyAction,
  onReplyDoubleClick,
  onOpenMenu,
  onOpenMenuFromButton,
  onRowClick,
  onTouchEnd,
  onCallPeer
}: DmMessageRowProps) {
  const m = message
  const own = m.senderId === meId
  const isDeleted = Boolean(m.deletedAt) && !isDeleting
  // Ищем приглашение только в живом тексте: у удалённого сообщения содержимого нет,
  // а поиск по переписке подсвечивает совпадения в исходном тексте.
  const invite = isDeleted || searchQuery ? null : findInviteInText(m.content)
  // Кружок без текста, ответа и приглашения — вообще без пузыря: только сам круг,
  // прямоугольная обводка вокруг него не нужна (у круга своя, кольцевая).
  const circleOnly =
    !isDeleted && !m.replyTo && !m.content && !invite && isVideoCircle(m.attachmentName, m.attachmentType || '')

  // Пропущенный звонок — не сообщение, а отметка о событии: без пузыря, аватарки и
  // действий (отвечать, реагировать и закреплять тут нечего). Зато с кнопкой
  // «Перезвонить» — за ней сюда и приходят.
  if (m.kind === 'missed_call') {
    return (
      <div className={cx('ms-system', isDeleting && 'ms-deleting')} data-mid={m.id}>
        <Icon name="phone" size={14} className="ms-system-ic" />
        <span>{own ? 'Вы звонили — не дозвонились' : 'Пропущенный звонок'}</span>
        <span className="ms-system-time">{formatTime(m.createdAt)}</span>
        {!own && (
          <button type="button" className="ms-system-action" onClick={onCallPeer}>
            Перезвонить
          </button>
        )}
      </div>
    )
  }

  // Время и состояние доставки — в одной коробке. Обычно она «прозрачная»
  // (display: contents), и оба значка ведут себя как раньше; а там, где подпись
  // кладётся плашкой поверх снимка, коробка становится самой плашкой — тогда
  // время и галочка стоят в строке и наложиться друг на друга не могут.
  const meta = (
    <span className="ms-meta">
      <span
        className="ms-time ms-time-select"
        title="Выбрать сообщение"
        onClick={(e) => {
          e.stopPropagation()
          if (!isDeleting) onToggleSelect(m.id)
        }}
      >
        {formatTime(m.createdAt)}
      </span>
      {own &&
        (m.delivery === 'error' ? (
          <button
            type="button"
            className="ms-delivery error"
            title="Не отправлено — нажмите, чтобы повторить"
            aria-label="Повторить отправку"
            onClick={() => onRetry(m)}
          >
            <Icon name="retry" size={12} />
          </button>
        ) : m.delivery === 'sending' ? (
          <span className="ms-delivery sending" title="Отправляется">
            <Icon name="clock" size={13} />
          </span>
        ) : m.delivery === 'read' ? (
          <span className="ms-delivery read" title="Прочитано">
            <Icon name="check-double" size={15} />
          </span>
        ) : (
          <span className="ms-delivery" title="Доставлено">
            <Icon name="check" size={14} />
          </span>
        ))}
    </span>
  )
  // Реакции живут ВНУТРИ пузыря: под текстом, слева, а время уходит вправо от них.
  // Отдельной пилюлей под пузырём они читались как ещё одно сообщение — и визуально
  // отрывались от того, на что поставлены.
  const reactions = !isDeleted && m.reactions?.length ? m.reactions : undefined

  return (
    <div
      className={cx(
        'ms-row',
        own && 'own',
        isDeleting && 'ms-deleting',
        m.pinned && 'pinned',
        selectMode && 'selecting',
        selected && 'selected',
      )}
      data-mid={m.id}
      onClick={
        selectMode && !isDeleting
          ? () => onRowClick(m)
          : undefined
      }
      onTouchEnd={
        isMobile && !selectMode && !isDeleting
          ? (e) => onTouchEnd(e, m)
          : undefined
      }
    >
      {own && !isDeleted && m.delivery !== 'sending' && m.delivery !== 'error' && (
        <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => onOpenMenuFromButton(event, m)}>⋯</button>
      )}
      <div className="ms-message">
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
        <div className="ms-bubble-stage">
          <div
            className={cx(
              'ms-bubble',
              isDeleted && 'deleted',
              // Одна гифка/стикер без ответа и вложений — без пузыря (media-only)
              !isDeleted && !m.attachmentUrl && !m.replyTo && !!m.content && isGifOnly(m.content) && 'media-only',
              // Стикер компактнее гифки — пузырь не растягивается на мобильную ширину
              !isDeleted && !m.attachmentUrl && !m.replyTo && !!m.content && isStickerOnly(m.content) && 'sticker-only',
              // Сообщение из одних эмодзи — тоже без фиолетового пузыря, только крупные эмодзи
              !isDeleted && !m.attachmentUrl && !m.replyTo && !!m.content && isEmojiOnly(m.content) && 'emoji-only',
              // Картинка/видео и карточка приглашения — от пузыря только тонкий контур
              !isDeleted && !circleOnly && (!!invite || isVisualAttachment(m)) && 'slim',
              // Кружок — совсем без пузыря и рамки
              circleOnly && 'circle'
            )}
            onMouseUp={(event) => onShowCopyAction(event, m)}
            onDoubleClick={(event) => onReplyDoubleClick(event, m)}
            onContextMenu={(event) => onOpenMenu(event, m)}
          >
        {!isDeleted && m.replyTo && (
          <ReplyQuote
            name={nameOf(m.replyTo.sender)}
            preview={replyPreviewText(m.replyTo)}
            onClick={() => onScrollToMessage(m.replyTo!.id)}
          />
        )}
        {isDeleted ? (
          <span className="ms-deleted-text">Сообщение удалено</span>
        ) : (
          <>
            {invite ? (
              // Приглашение показываем карточкой, а саму ссылку из текста убираем:
              // длинный /#/join/КОД в переписке не читают, по нему щёлкают вслепую.
              <>
                {invite.text && <span data-i18n-skip>{renderContent(invite.text, membersMap, undefined, undefined, undefined, thread === 'main' ? token : undefined)}</span>}
                <InviteCard code={invite.code} />
              </>
            ) : (
              // При поиске показываем оригинал: подсветка совпадений считается по
              // исходному тексту, в переводе искомых слов может не быть вовсе.
              m.content && (searchQuery && m.content.toLocaleLowerCase('ru-RU').includes(searchQuery) ? (
                <span data-i18n-skip>{highlight(m.content, searchQuery)}</span>
              ) : (
                <MessageText
                  text={m.content}
                  own={own}
                  render={(value) => renderContent(value, membersMap, undefined, undefined, undefined, thread === 'main' && !m.encrypted ? token : undefined)}
                />
              ))
            )}
            {m.attachmentUrl && (
              <DmAttachmentView
                url={m.attachmentUrl}
                fileKey={m.fileKey}
                mimeType={m.attachmentType || ''}
                name={m.attachmentName || 'файл'}
              />
            )}
          </>
        )}
        {m.editedAt && !isDeleted && <span className="ms-edited">изменено</span>}
        {reactions ? (
          <div className="ms-bubble-foot">
            <MessageReactions reactions={reactions} onToggle={(emoji) => void onToggleReaction(m, emoji)} />
            {meta}
          </div>
        ) : (
          meta
        )}
          </div>
          {/* При удалении сам пузырь дробится на кусочки-клоны и разлетается — их строит
              playMessageDeletionAnimation в JS (оверлей поверх пузыря). Декоративных
              частиц в разметке нет. */}
        </div>
      </div>
      {!own && !isDeleted && m.delivery !== 'sending' && m.delivery !== 'error' && (
        <button type="button" className="ms-message-more" aria-label="Действия сообщения" onClick={(event) => onOpenMenuFromButton(event, m)}>⋯</button>
      )}
    </div>
  )
}

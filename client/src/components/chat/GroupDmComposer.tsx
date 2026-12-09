import type { ChangeEvent, Dispatch, FormEvent, RefObject, SetStateAction } from 'react'
import { Icon } from '../ui/Icon'
import ComposerBanner from './ComposerBanner'
import type { MediaTab } from '../MediaPicker'
import { keepFocusOnMouseDown } from '../../lib/composerFocus'
import { pinChatToBottomDuringLayout } from '../../lib/platform/keyboardScroll'
import ComposerAttachments from './ComposerAttachments'
import ComposerMediaPicker from './ComposerMediaPicker'
import ComposerTextField from './ComposerTextField'
import { replyPreviewText } from '../../lib/groupDmMessages'
import { fileUrl } from '../../lib/net/api'
import type { Attachment, GroupDmMessage } from '../../app/AppData'

export interface GroupDmComposerProps {
  send: (event: FormEvent) => void
  editingMessage: GroupDmMessage | null
  editError: string
  replyTo: GroupDmMessage | null
  nameOf: (user: { username: string; displayName?: string | null }) => string
  cancelEditing: () => void
  setReplyTo: Dispatch<SetStateAction<GroupDmMessage | null>>
  pickerTab: MediaTab | null
  setPickerTab: Dispatch<SetStateAction<MediaTab | null>>
  setText: Dispatch<SetStateAction<string>>
  sendGif: (url: string) => void
  pendingFiles: Attachment[]
  removePendingFile: (index: number) => void
  uploading: boolean
  sendError: string
  fileRef: RefObject<HTMLInputElement | null>
  handleFilePick: (event: ChangeEvent<HTMLInputElement>) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  text: string
  isMobile: boolean
  msgsRef: RefObject<HTMLDivElement | null>
  groupId: string
  groupName: string
  notifyGroupDmTyping: (groupId: string) => void
  editingBusy: boolean
}

// Композер групповой лички: баннер ответа/правки, пикер медиа, выбранные
// файлы и строка ввода. Вынесен из GroupDmPage презентационным компонентом
// по образцу DmComposer: отправка, правка и загрузка файлов остаются в
// странице и приходят колбэками и ref'ами.
//
// Enter на мобилке всегда переносит строку (отправка кнопкой) — то же правило,
// что в DmComposer; на десктопе Enter отправляет, Shift+Enter — перенос,
// isComposing не рвёт ввод через IME. Раньше в группе Enter отправлял и на
// мобилке — правило унифицировано по решению владельца продукта.
export default function GroupDmComposer({
  send,
  editingMessage,
  editError,
  replyTo,
  nameOf,
  cancelEditing,
  setReplyTo,
  pickerTab,
  setPickerTab,
  setText,
  sendGif,
  pendingFiles,
  removePendingFile,
  uploading,
  sendError,
  fileRef,
  handleFilePick,
  textareaRef,
  text,
  isMobile,
  msgsRef,
  groupId,
  groupName,
  notifyGroupDmTyping,
  editingBusy
}: GroupDmComposerProps) {
  return (
    <form className="ms-composer" onSubmit={send}>
      <ComposerBanner
        editing={!!editingMessage}
        editError={editError}
        reply={replyTo ? { name: nameOf(replyTo.sender), preview: replyPreviewText(replyTo) } : null}
        onCancelEdit={cancelEditing}
        onCancelReply={() => setReplyTo(null)}
      />
      <ComposerMediaPicker
        tab={pickerTab}
        editing={!!editingMessage}
        onTabChange={setPickerTab}
        onPickEmoji={(em) => setText((t) => t + em)}
        onPickGif={(gif) => sendGif(gif.url)}
        onClose={() => setPickerTab(null)}
      />
      <ComposerAttachments
        suppressed={!!editingMessage}
        items={pendingFiles.map((file, index) => ({
          key: `${file.url}:${index}`,
          imageSrc: file.type.startsWith('image/') ? fileUrl(file.url) : null,
          name: file.name,
          size: file.size,
        }))}
        uploading={uploading}
        sendError={sendError}
        removeDisabled={uploading}
        onRemove={removePendingFile}
      />
      <div className="ms-comp-row">
        <input ref={fileRef} type="file" hidden multiple onChange={handleFilePick} />
        <button type="button" className="ms-comp-ic" title="Прикрепить файл" disabled={uploading || !!editingMessage} onClick={() => fileRef.current?.click()}>
          <Icon name="paperclip" size={20} />
        </button>
        <ComposerTextField
          textareaRef={textareaRef}
          text={text}
          placeholder={`Сообщение в «${groupName}»`}
          maxLength={2000}
          onChange={(event) => {
            setText(event.target.value)
            // При правке уже отправленного сообщения «печатает…» не шлём — событие
            // означает новое сообщение, а его в этот момент никто не набирает.
            if (event.target.value && !editingMessage) notifyGroupDmTyping(groupId)
          }}
          // Мобилка: клавиатура сжимает экран — доматываем чат к последнему сообщению
          onFocus={() => {
            if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
          }}
          onPointerDown={() => {
            if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && editingMessage) {
              event.preventDefault()
              cancelEditing()
              return
            }
            // Десктоп: Enter — отправить, Shift+Enter — перенос строки.
            // Мобилка: Enter всегда переносит строку (отправка кнопкой), чтобы можно
            // было писать в несколько строк. isComposing — не рвать ввод через IME.
            if (!isMobile && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
          onEmojiClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
        />
        <button
          className="ms-send"
          type="submit"
          // Не отдаём кнопке фокус: иначе поле теряет его ещё до сабмита и Android
          // прячет клавиатуру после каждого сообщения (см. composerFocus).
          onMouseDown={keepFocusOnMouseDown}
          disabled={uploading || editingBusy || (editingMessage ? !text.trim() || text.trim() === editingMessage.content.trim() : !text.trim() && pendingFiles.length === 0)}
          title={editingMessage ? 'Сохранить изменения' : 'Отправить'}
        >
          <Icon name="send" size={20} />
        </button>
      </div>
    </form>
  )
}

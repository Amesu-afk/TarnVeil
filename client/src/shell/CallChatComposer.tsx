import type { ChangeEvent, Dispatch, FormEvent, RefObject, SetStateAction } from 'react'
import { Icon } from '../components/ui/Icon'
import ComposerBanner from '../components/chat/ComposerBanner'
import MediaPicker, { type MediaTab } from '../components/MediaPicker'
import { cx } from '../lib/ui'
import { formatSize } from '../lib/format'
import { replyPreviewText } from '../lib/dmMessages'
import { keepFocusOnMouseDown } from '../lib/composerFocus'
import type { DMMessage } from '../app/AppData'

export interface CallChatComposerProps {
  send: (event: FormEvent) => void
  fileInputRef: RefObject<HTMLInputElement | null>
  handleFileSelect: (event: ChangeEvent<HTMLInputElement>) => void
  editingMessage: DMMessage | null
  editError: string
  replyTo: DMMessage | null
  meId: string
  peerName: string
  finishEditing: () => void
  onCancelReply: () => void
  pickerTab: MediaTab | null
  setPickerTab: Dispatch<SetStateAction<MediaTab | null>>
  setText: Dispatch<SetStateAction<string>>
  sendGif: (url: string) => void
  clipboardFiles: File[]
  onRemoveClipboardFile: (index: number) => void
  uploading: boolean
  voiceSending: boolean
  recording: boolean
  recordSeconds: number
  cancelRecording: () => void
  sendRecording: () => void
  startRecording: () => void
  canSubmit: boolean
  editingBusy: boolean
  multiline: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  text: string
  open: boolean
}

function fmtRec(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// Композер чата звонка: вложения из буфера, баннер ответа/правки, пикер медиа,
// запись голосового и строка ввода. Вынесен из CallChatPanel презентационным
// компонентом по образцу DmComposer: отправка, запись и загрузка файлов
// остаются в панели и приходят колбэками и ref'ами.
export default function CallChatComposer({
  send,
  fileInputRef,
  handleFileSelect,
  editingMessage,
  editError,
  replyTo,
  meId,
  peerName,
  finishEditing,
  onCancelReply,
  pickerTab,
  setPickerTab,
  setText,
  sendGif,
  clipboardFiles,
  onRemoveClipboardFile,
  uploading,
  voiceSending,
  recording,
  recordSeconds,
  cancelRecording,
  sendRecording,
  startRecording,
  canSubmit,
  editingBusy,
  multiline,
  textareaRef,
  text,
  open
}: CallChatComposerProps) {
  return (
    <form className="cs-chat-compose" onSubmit={send}>
      <input type="file" ref={fileInputRef} hidden multiple onChange={handleFileSelect} />
      {!editingMessage && clipboardFiles.length > 0 && (
        <div className="ms-attach-list" aria-label="Выбранные файлы">
          {clipboardFiles.map((file, index) => (
            <div className="ms-attach" key={index}>
              <Icon name="paperclip" size={16} />
              <span className="ms-attach-name">{file.name}</span>
              <span className="ms-attach-size">{formatSize(file.size)}</span>
              <button type="button" className="ms-attach-x" aria-label={`Убрать ${file.name}`} disabled={uploading}
                onClick={() => onRemoveClipboardFile(index)}>
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <ComposerBanner
        editing={!!editingMessage}
        editError={editError}
        reply={replyTo ? { name: replyTo.senderId === meId ? 'Вы' : peerName, preview: replyPreviewText(replyTo) } : null}
        onCancelEdit={finishEditing}
        onCancelReply={onCancelReply}
      />

      {/* MediaPicker — выезжает вверх над формой */}
      {pickerTab && (
        <MediaPicker
          tab={pickerTab}
          onTabChange={setPickerTab}
          mediaEnabled={!editingMessage}
          onPickEmoji={(em) => setText((t) => t + em)}
          onPickGif={(gif) => sendGif(gif.url)}
          onClose={() => setPickerTab(null)}
        />
      )}

      {/* Бар записи голосового */}
      {recording ? (
        <div className="cs-rec-bar">
          <button type="button" className="cs-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
            <Icon name="trash" size={20} />
          </button>
          <div className="cs-rec-info">
            <span className="cs-rec-dot" />
            Запись… {fmtRec(recordSeconds)}
          </div>
          <button type="button" className="cs-comp-send" title="Отправить голосовое" onClick={sendRecording}>
            <Icon name="send" size={20} />
          </button>
        </div>
      ) : (
        /* Обычная строка ввода */
        <div className="cs-comp-row">
          <button
            type="button"
            className="cs-comp-attach"
            title="Прикрепить файл"
            disabled={uploading || voiceSending || !!editingMessage}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="paperclip" size={20} />
          </button>
          <div className={cx('cs-comp-field', multiline && 'multiline')}>
            <textarea
              ref={textareaRef}
              value={text}
              rows={1}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && editingMessage) {
                  e.preventDefault()
                  finishEditing()
                  return
                }
                if (e.key === 'Escape' && replyTo) {
                  e.preventDefault()
                  onCancelReply()
                  return
                }
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send(e as unknown as FormEvent)
                }
              }}
              placeholder={editingMessage ? 'Измените сообщение…' : 'Написать сообщение…'}
              autoFocus={open}
            />
            <button
              type="button"
              className="cs-comp-emoji"
              title="Эмодзи, GIF и стикеры"
              data-picker-toggle
              onClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
            >
              <Icon name="smile" size={20} />
            </button>
          </div>
          <button
            type={canSubmit ? 'submit' : 'button'}
            className="cs-comp-send"
            // Не отдаём кнопке фокус в режиме отправки: иначе поле теряет его ещё до
            // сабмита и Android прячет клавиатуру (см. composerFocus). В режиме записи
            // не трогаем — там свой обработчик.
            onMouseDown={canSubmit ? keepFocusOnMouseDown : undefined}
            disabled={voiceSending || uploading || editingBusy || (!!editingMessage && !canSubmit)}
            title={editingMessage ? 'Сохранить изменения' : canSubmit ? 'Отправить' : 'Записать голосовое'}
            onClick={editingMessage || canSubmit ? undefined : startRecording}
          >
            <Icon name={editingMessage || canSubmit ? 'send' : 'mic'} size={20} />
          </button>
        </div>
      )}
    </form>
  )
}

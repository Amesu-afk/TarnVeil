import type { ChangeEvent, Dispatch, FormEvent, RefObject, SetStateAction } from 'react'
import { Icon } from '../ui/Icon'
import ComposerBanner from './ComposerBanner'
import MediaPicker, { type MediaTab } from '../MediaPicker'
import RecordWave from '../RecordWave'
import { cx } from '../../lib/ui'
import { formatSize } from '../../lib/format'
import { replyPreviewText } from '../../lib/dmMessages'
import { fileUrl } from '../../lib/net/api'
import { keepComposerFocusOnPointerDown, keepFocusOnMouseDown } from '../../lib/composerFocus'
import { pinChatToBottomDuringLayout } from '../../lib/platform/keyboardScroll'
import type { Attachment, DMMessage, PersonUser } from '../../app/AppData'
import type { CircleCameraFacing } from '../../lib/circleCapture'
import type { useHoldToRecord } from '../../hooks/useHoldToRecord'

export interface PendingDmAttachment {
  attachment: Attachment
  fileKey: string | null
  previewUrl: string | null
}

  function fmtRec(s: number): string {
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

type RecordGesture = ReturnType<typeof useHoldToRecord>

export interface DmComposerProps {
  send: (event: FormEvent<HTMLFormElement>) => void
  fileInputRef: RefObject<HTMLInputElement | null>
  handleFilePick: (event: ChangeEvent<HTMLInputElement>) => void
  editingMessage: DMMessage | null
  editError: string
  replyTo: DMMessage | null
  nameOf: (user: { username: string; displayName?: string | null }) => string
  peer: PersonUser
  cancelEditing: () => void
  setReplyTo: Dispatch<SetStateAction<DMMessage | null>>
  pickerTab: MediaTab | null
  setPickerTab: Dispatch<SetStateAction<MediaTab | null>>
  setText: Dispatch<SetStateAction<string>>
  sendGif: (url: string) => void
  pendingFiles: PendingDmAttachment[]
  removePendingFile: (index: number) => void
  uploading: boolean
  uploadError: string
  sendError: string
  voiceSending: boolean
  circleSending: boolean
  mobileRecording: boolean
  recording: boolean
  circleRecording: boolean
  circleCameraFacing: CircleCameraFacing
  circlePreviewRef: RefObject<HTMLVideoElement | null>
  recordSeconds: number
  recordGesture: RecordGesture
  cancelRecording: () => void
  sendRecording: () => void
  isMobile: boolean
  canSwitchCamera: boolean
  circleCameraSwitching: boolean
  switchCircleCamera: () => Promise<void>
  recordCancelRef: RefObject<HTMLButtonElement | null>
  keyChangeBlocksSend: boolean
  multiline: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
  text: string
  msgsRef: RefObject<HTMLDivElement | null>
  notifyDmTyping: (userId: string, thread: 'main' | 'secret') => void
  userId: string
  thread: 'main' | 'secret'
  submit: () => void
  recStreamRef: RefObject<MediaStream | null>
  sendBtnRef: RefObject<HTMLButtonElement | null>
  canSubmitMessage: boolean
  editingBusy: boolean
  threadE2eStatus: 'active' | 'peer-not-ready' | 'unavailable'
  recordMode: 'mic' | 'video'
  setRecordMode: Dispatch<SetStateAction<'mic' | 'video'>>
  startRecording: (signal?: AbortSignal) => Promise<boolean>
  startCircleRecording: (signal?: AbortSignal) => Promise<boolean>
}

// Композер лички: вложения, пикер, запись голосовых и видеосообщений.
// Вынесен из DmPage презентационным компонентом: отправка, запись и загрузка
// файлов остаются в странице и приходят колбэками и ref'ами.
export default function DmComposer({
  send,
  fileInputRef,
  handleFilePick,
  editingMessage,
  editError,
  replyTo,
  nameOf,
  peer,
  cancelEditing,
  setReplyTo,
  pickerTab,
  setPickerTab,
  setText,
  sendGif,
  pendingFiles,
  removePendingFile,
  uploading,
  uploadError,
  sendError,
  voiceSending,
  circleSending,
  mobileRecording,
  recording,
  circleRecording,
  circleCameraFacing,
  circlePreviewRef,
  recordSeconds,
  recordGesture,
  cancelRecording,
  sendRecording,
  isMobile,
  canSwitchCamera,
  circleCameraSwitching,
  switchCircleCamera,
  recordCancelRef,
  keyChangeBlocksSend,
  multiline,
  textareaRef,
  text,
  msgsRef,
  notifyDmTyping,
  userId,
  thread,
  submit,
  recStreamRef,
  sendBtnRef,
  canSubmitMessage,
  editingBusy,
  threadE2eStatus,
  recordMode,
  setRecordMode,
  startRecording,
  startCircleRecording
}: DmComposerProps) {
  return (
        <form className="ms-composer" onSubmit={send}>
          <input type="file" ref={fileInputRef} hidden multiple onChange={handleFilePick} />
          <ComposerBanner
            editing={!!editingMessage}
            editError={editError}
            reply={replyTo ? { name: nameOf(replyTo.sender), preview: replyPreviewText(replyTo) } : null}
            onCancelEdit={cancelEditing}
            onCancelReply={() => setReplyTo(null)}
          />
          {pickerTab && (
            <MediaPicker
              tab={editingMessage ? 'emoji' : pickerTab}
              onTabChange={setPickerTab}
              mediaEnabled={!editingMessage}
              onPickEmoji={(em) => setText((t) => t + em)}
              onPickGif={(gif) => sendGif(gif.url)}
              onClose={() => setPickerTab(null)}
            />
          )}
          {!editingMessage && pendingFiles.length > 0 && (
            <div className="ms-attach-list" aria-label="Выбранные файлы">
              {pendingFiles.map((item, index) => (
                <div className="ms-attach" key={`${item.attachment.url}:${index}`}>
                  {item.attachment.type.startsWith('image/') ? (
                    // Локальный blob-превью, а не серверный URL — при E2EE сервер хранит шифротекст.
                    <img className="ms-attach-thumb" src={item.previewUrl ?? fileUrl(item.attachment.url)} alt="" />
                  ) : (
                    <Icon name="link" size={16} />
                  )}
                  <span className="ms-attach-name">{item.attachment.name}</span>
                  <span className="ms-attach-size">{formatSize(item.attachment.size)}</span>
                  <button
                    type="button"
                    className="ms-attach-x"
                    title="Убрать"
                    aria-label={`Убрать ${item.attachment.name}`}
                    onClick={() => removePendingFile(index)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {!editingMessage && uploading && (
            <div className="ms-attach"><span className="ms-attach-load">Загрузка файлов…</span></div>
          )}
          {!editingMessage && uploadError && <div className="ms-attach-err">{uploadError}</div>}
          {sendError && <div className="ms-attach-err">{sendError}</div>}
          {voiceSending && (
            <div className="ms-attach">
              <span className="ms-attach-load">Отправка голосового…</span>
            </div>
          )}
          {circleSending && (
            <div className="ms-attach">
              <span className="ms-attach-load">Отправка видеосообщения…</span>
            </div>
          )}
          {mobileRecording && (
            <div
              className={cx('ms-mobile-recording', recording && 'is-voice')}
              role={circleRecording ? 'group' : undefined}
              aria-label={circleRecording ? 'Запись видеосообщения' : undefined}
            >
              {circleRecording && (
                <div className={cx('ms-circle-rec-preview', circleCameraFacing === 'environment' && 'is-rear')}>
                  <video ref={circlePreviewRef} autoPlay muted playsInline />
                  <span className="ms-circle-rec-time">
                    <span className="ms-rec-dot" />
                    {fmtRec(recordSeconds)}
                  </span>
                </div>
              )}
              <div className={cx('ms-record-hint', recordGesture.cancelReady && 'is-cancel-ready')}>
                {recordGesture.locked ? 'Запись закреплена — нажмите отправить' : recordGesture.cancelReady ? 'Отпустите для отмены' : 'Отпустите, чтобы отправить'}
              </div>
            </div>
          )}
          {!isMobile && circleRecording ? (
            <div className="ms-circle-rec">
              <button type="button" className="ms-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
                <Icon name="trash" size={20} />
              </button>
              <div className="ms-circle-rec-preview">
                <video ref={circlePreviewRef} autoPlay muted playsInline />
                <span className="ms-circle-rec-time">
                  <span className="ms-rec-dot" />
                  {fmtRec(recordSeconds)}
                </span>
              </div>
              <button type="button" className="ms-send" title="Отправить видеосообщение" onClick={sendRecording}>
                <Icon name="send" size={20} />
              </button>
            </div>
          ) : !isMobile && recording ? (
            <div className="ms-rec-bar">
              <button type="button" className="ms-rec-cancel" title="Отменить запись" onClick={cancelRecording}>
                <Icon name="trash" size={20} />
              </button>
              <div className="ms-rec-info">
                <span className="ms-rec-dot" />
                <RecordWave streamRef={recStreamRef} active={recording} />
                <span className="ms-rec-time">{fmtRec(recordSeconds)}</span>
              </div>
              <button type="button" className="ms-send" title="Отправить голосовое" onClick={sendRecording}>
                <Icon name="send" size={20} />
              </button>
            </div>
          ) : (
            <div className={cx('ms-comp-row', mobileRecording && 'is-recording', mobileRecording && recordGesture.cancelReady && 'is-cancel-ready')}>
              {mobileRecording && !recordGesture.locked && (
                <div className="ms-record-lock" aria-label="Свайп вверх — запись без удержания" style={{ opacity: 0.6 + recordGesture.lockProgress * 0.4, transform: `translateY(${-recordGesture.lockProgress * 8}px)` }}>
                  <Icon name="lock" size={18} />
                  <Icon name="chevron" size={16} />
                </div>
              )}
              {isMobile && circleRecording && canSwitchCamera && (
                <button
                  type="button"
                  className="ms-record-camera-switch"
                  title={circleCameraFacing === 'user' ? 'Переключить на заднюю камеру' : 'Переключить на переднюю камеру'}
                  disabled={circleCameraSwitching}
                  onMouseDown={keepFocusOnMouseDown}
                  onPointerDown={(e) => keepComposerFocusOnPointerDown(e, textareaRef.current)}
                  onClick={() => { void switchCircleCamera() }}
                >
                  <Icon name="camera-switch" size={21} />
                </button>
              )}
              <button
                ref={recordCancelRef}
                type="button"
                className={cx('ms-comp-ic', mobileRecording && 'ms-rec-cancel')}
                title={mobileRecording ? 'Отменить запись' : 'Прикрепить файл'}
                disabled={!!editingMessage || keyChangeBlocksSend}
                onPointerDown={mobileRecording ? (e) => keepComposerFocusOnPointerDown(e, textareaRef.current) : undefined}
                onClick={mobileRecording ? cancelRecording : () => fileInputRef.current?.click()}
              >
                <Icon name={mobileRecording ? 'trash' : 'paperclip'} size={20} />
              </button>
              <div className={'ms-comp-field' + (multiline ? ' multiline' : '')}>
                <textarea
                  ref={textareaRef}
                  value={text}
                  rows={1}
                  disabled={keyChangeBlocksSend}
                  // Мобилка: клавиатура сжимает экран — доматываем чат к последнему сообщению
                  onFocus={() => {
                    if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
                  }}
                  onPointerDown={() => {
                    if (isMobile) pinChatToBottomDuringLayout(msgsRef.current)
                  }}
                  onChange={(e) => {
                    setText(e.target.value)
                    if (e.target.value) notifyDmTyping(userId, thread)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && editingMessage) {
                      e.preventDefault()
                      cancelEditing()
                      return
                    }
                    if (e.key === 'Escape' && replyTo) {
                      e.preventDefault()
                      setReplyTo(null)
                      return
                    }
                    // Десктоп: Enter — отправить, Shift+Enter — перенос строки.
                    // Мобилка: Enter всегда переносит строку (отправка кнопкой), чтобы можно
                    // было писать в несколько строк. isComposing — не рвать ввод через IME.
                    if (!isMobile && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      submit()
                    }
                  }}
                  placeholder={editingMessage ? 'Измените сообщение…' : isMobile ? 'Сообщение…' : `Сообщение для ${nameOf(peer)}`}
                />
                <button
                  type="button"
                  className="ms-comp-emoji"
                  title="Эмодзи, GIF и стикеры"
                  data-picker-toggle
                  disabled={mobileRecording}
                  onClick={() => setPickerTab((t) => (t ? null : 'emoji'))}
                >
                  <Icon name="smile" size={20} />
                </button>
                {isMobile && recording && (
                  <div
                    className="ms-rec-info ms-record-voice"
                    role="group"
                    aria-label="Запись голосового"
                    style={{ opacity: recordGesture.cancelReady ? 0 : Math.max(0, 1 - recordGesture.dragProgress * 2) }}
                  >
                    <span className="ms-rec-dot" />
                    <RecordWave streamRef={recStreamRef} active={recording} />
                    <span className="ms-rec-time">{fmtRec(recordSeconds)}</span>
                  </div>
                )}
                <span
                  className="ms-record-track-hint"
                  aria-hidden="true"
                  style={mobileRecording ? { opacity: recordGesture.cancelReady ? 1 : recording ? 0 : Math.max(0, 1 - recordGesture.dragProgress * 2) } : undefined}
                >
                  {recordGesture.cancelReady ? 'Отпустите для отмены' : <><span className="ms-record-track-arrow">‹</span>К корзине для отмены</>}
                </span>
              </div>
              {(() => {
                const isSend = mobileRecording ? recordGesture.locked : !!editingMessage || canSubmitMessage
                const sendIcon = isSend ? 'send' : mobileRecording && recordGesture.cancelReady ? 'trash' : recordMode === 'mic' ? 'mic' : 'video'
                return (
                  <div className="ms-send-wrap" style={mobileRecording ? { transform: `translateX(${recordGesture.dragOffset}px)` } : undefined}>
                    <button
                      ref={sendBtnRef}
                      type={canSubmitMessage && !mobileRecording ? 'submit' : 'button'}
                      className={cx('ms-send', isMobile && (!isSend || mobileRecording) && 'ms-record-touch', mobileRecording && 'is-recording')}
                      disabled={uploading || voiceSending || circleSending || editingBusy || keyChangeBlocksSend || (!!editingMessage && !canSubmitMessage) || (thread === 'secret' && threadE2eStatus !== 'active')}
                      title={
                        mobileRecording
                          ? recordGesture.locked ? circleRecording ? 'Отправить видеосообщение' : 'Отправить голосовое' : recordGesture.cancelReady ? 'Отпустите для отмены' : 'Отпустите, чтобы отправить · Доведите до корзины для отмены'
                          : editingMessage
                          ? 'Сохранить изменения'
                          : canSubmitMessage
                            ? 'Отправить'
                            : isMobile
                              ? recordMode === 'mic'
                                ? 'Голосовое: удерживайте для записи, нажмите для видео'
                                : 'Видео: удерживайте для записи, нажмите для голосового'
                              : recordMode === 'mic'
                                ? 'Записать голосовое (правый клик — видео)'
                                : 'Записать видео (правый клик — голосовое)'
                      }
                      // Сохраняем фокус в поле: закрытие клавиатуры сдвигает кнопку
                      // под пальцем. Pointer-жест удержания от mousedown не зависит.
                      onMouseDown={isSend || isMobile ? keepFocusOnMouseDown : undefined}
                      onClick={(e) => {
                        if (isMobile) {
                          // Гасим click после отпускания, даже если кнопка уже стала
                          // отправкой текста: черновик не должен уйти вместе с записью.
                          if (!recordGesture.onClick(e, !isSend)) return
                          if (mobileRecording && recordGesture.locked) sendRecording()
                          return
                        }
                        if (isSend) return // отправку берёт на себя type=submit
                        void (recordMode === 'mic' ? startRecording : startCircleRecording)()
                      }}
                      // Правый клик по кнопке записи переключает микрофон ↔ видео (пока нет текста)
                      onContextMenu={(e) => {
                        if (isSend) return
                        e.preventDefault()
                        if (!isMobile) setRecordMode((m) => (m === 'mic' ? 'video' : 'mic'))
                      }}
                      onPointerDown={isMobile ? (e) => {
                        keepComposerFocusOnPointerDown(e, textareaRef.current)
                        recordGesture.onPointerDown(e, !isSend)
                      } : undefined}
                    >
                      <span key={sendIcon} className="ms-send-ic">
                        <Icon name={sendIcon} size={20} />
                      </span>
                    </button>
                  </div>
                )
              })()}
            </div>
          )}
        </form>
  )
}

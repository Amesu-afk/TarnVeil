export type AttachmentPreviewSource = {
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
}

// Короткая подпись вложения для превью списков (последнее сообщение диалога,
// уведомления): по типу пишем «Изображение»/«GIF»/«Видео»/«Голосовое сообщение»,
// а не имя файла или ссылку; читаемое имя оставляем только «настоящим» файлам.
export function attachmentPreview(source: AttachmentPreviewSource): string {
  if (!source.attachmentUrl && !source.attachmentName) return ''
  const type = source.attachmentType?.toLowerCase() ?? ''
  if (type.startsWith('audio/')) return 'Голосовое сообщение'
  if (type === 'image/gif') return 'GIF'
  if (type.startsWith('image/')) return 'Изображение'
  if (type.startsWith('video/')) return 'Видео'
  return source.attachmentName ? `📎 ${source.attachmentName}` : '📎 Вложение'
}

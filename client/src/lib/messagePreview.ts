import { isVideoCircle } from './videoCircle'

export type AttachmentPreviewSource = {
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
}

// Короткая подпись вложения для превью списков (последнее сообщение диалога,
// уведомления): по типу пишем «Изображение»/«GIF»/«Видео»/«Голосовое сообщение»,
// а не имя файла или ссылку; читаемое имя оставляем только «настоящим» файлам.
// Вложение, которое смотрят, а не скачивают: картинка, гифка, видео. У таких сообщений
// пузырь превращается в тонкую обводку — плотная заливка вокруг картинки читается рамкой.
// Голосовые сюда не входят: у них своя плашка с волной, ей фон пузыря как раз нужен.
export function isVisualAttachment(source: AttachmentPreviewSource): boolean {
  if (!source.attachmentUrl) return false
  const type = source.attachmentType?.toLowerCase() ?? ''
  return type.startsWith('image/') || type.startsWith('video/')
}

export function attachmentPreview(source: AttachmentPreviewSource): string {
  if (!source.attachmentUrl && !source.attachmentName) return ''
  const type = source.attachmentType?.toLowerCase() ?? ''
  if (type.startsWith('audio/')) return 'Голосовое сообщение'
  if (type === 'image/gif') return 'GIF'
  if (type.startsWith('image/')) return 'Изображение'
  if (isVideoCircle(source.attachmentName, type)) return 'Видеосообщение'
  if (type.startsWith('video/')) return 'Видео'
  return source.attachmentName ? `📎 ${source.attachmentName}` : '📎 Вложение'
}

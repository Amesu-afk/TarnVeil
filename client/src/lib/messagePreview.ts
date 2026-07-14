export type AttachmentPreviewSource = {
  attachmentUrl?: string | null
  attachmentName?: string | null
  attachmentType?: string | null
}

export function attachmentPreview(source: AttachmentPreviewSource): string {
  if (!source.attachmentUrl && !source.attachmentName) return ''
  if (source.attachmentType?.toLowerCase().startsWith('audio/')) return 'Голосовое сообщение'
  return source.attachmentName ? `📎 ${source.attachmentName}` : '📎 Вложение'
}

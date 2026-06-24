// Безопасная нормализация вложения, пришедшего с клиента (личка, каналы, форум).
// url ОБЯЗАН указывать на наш /uploads/ — произвольным ссылкам не доверяем.
export interface Attachment {
  url: string
  name: string
  type: string
  size: number
}

const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024 // 10 МБ — как лимит загрузки

export function sanitizeAttachment(a: unknown): Attachment | null {
  if (!a || typeof a !== 'object') return null
  const { url, name, type, size } = a as Record<string, unknown>
  if (typeof url !== 'string' || !url.startsWith('/uploads/')) return null
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || size > MAX_ATTACHMENT_SIZE) return null
  return {
    url,
    name: typeof name === 'string' ? name.slice(0, 255) : 'файл',
    type: typeof type === 'string' ? type.slice(0, 100) : 'application/octet-stream',
    size
  }
}

// Карточка (embed) в посте форума, которую присылает вебхук.
//
// Строгая белая схема вместо «любого JSON»: боты — внешний код, и всё, что они
// присылают, рендерится в чужом клиенте. Никаких кнопок, scripts, iframe и стилей —
// только текст, цвет, ссылка и картинка. Картинки разрешены с https и из своих
// /uploads/ (иначе открывали бы смешанный контент и внутренние адреса).

export interface EmbedCard {
  title?: string
  description?: string
  color?: string
  image?: string
  url?: string
  footer?: string
}

const MAX_EMBED_BYTES = 4096
const LIMITS = { title: 256, description: 1024, footer: 256, url: 500, image: 500 } as const
const KEYS = new Set(['title', 'description', 'color', 'image', 'url', 'footer'])
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

function safeLink(value: string): boolean {
  return value.startsWith('https://') || value.startsWith('/uploads/')
}

export function validateEmbed(raw: unknown): { value: EmbedCard | null; error?: string } {
  if (raw === undefined || raw === null) return { value: null }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { value: null, error: 'embed должен быть объектом' }
  }
  const input = raw as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if (!KEYS.has(key)) return { value: null, error: `Неизвестное поле embed: ${key}` }
  }

  const card: EmbedCard = {}
  for (const key of ['title', 'description', 'footer'] as const) {
    const value = input[key]
    if (value === undefined) continue
    if (typeof value !== 'string') return { value: null, error: `${key} должен быть строкой` }
    const trimmed = value.trim()
    if (trimmed.length > LIMITS[key]) {
      return { value: null, error: `${key} длиннее ${LIMITS[key]} символов` }
    }
    if (trimmed) card[key] = trimmed
  }

  for (const key of ['url', 'image'] as const) {
    const value = input[key]
    if (value === undefined) continue
    if (typeof value !== 'string') return { value: null, error: `${key} должен быть строкой` }
    const trimmed = value.trim()
    if (trimmed.length > LIMITS[key]) {
      return { value: null, error: `${key} длиннее ${LIMITS[key]} символов` }
    }
    if (trimmed && !safeLink(trimmed)) {
      return { value: null, error: `${key}: разрешены только https:// и /uploads/` }
    }
    if (trimmed) card[key] = trimmed
  }

  if (input.color !== undefined) {
    if (typeof input.color !== 'string' || !COLOR.test(input.color.trim())) {
      return { value: null, error: 'color: ожидается #rgb или #rrggbb' }
    }
    card.color = input.color.trim()
  }

  if (!Object.keys(card).length) return { value: null, error: 'embed пуст' }
  if (Buffer.byteLength(JSON.stringify(card), 'utf8') > MAX_EMBED_BYTES) {
    return { value: null, error: 'embed больше 4 КБ' }
  }
  return { value: card }
}

// Для ответов API: сохранённая строка → объект. Повреждённый JSON не роняет
// страницу обсуждения — карточка просто не показывается.
export function embedForClient(stored: string | null | undefined): EmbedCard | null {
  if (!stored) return null
  try {
    const parsed = validateEmbed(JSON.parse(stored))
    return parsed.value
  } catch {
    return null
  }
}

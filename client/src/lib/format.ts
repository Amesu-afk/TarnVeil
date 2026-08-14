import { createElement, useState, useEffect, type ReactNode } from 'react'
import { api } from './net/api'
import { emojiRegex, isEmojiOnly } from './emoji'
import EmojiImg from '../components/EmojiImg'
import ChatImage from '../components/ui/ChatImage'

// Предикат «сообщение целиком из эмодзи» переиспользуют страницы чатов,
// чтобы рендерить такое сообщение без пузыря — рядом с isGifOnly.
export { isEmojiOnly }

// Форматирование имён и времени — вынесено из Chat.tsx, чтобы переиспользовать в новых страницах.

// Имя для отображения: ник, если задан, иначе логин.
export function displayOf(u: { username: string; displayName?: string | null }): string {
  return u.displayName || u.username
}

// «Был(а) в сети» — относительное время (1-в-1 как в старом интерфейсе).
export function formatLastSeen(iso?: string | null, now = Date.now()): string {
  if (!iso) return 'не в сети'
  const timestamp = new Date(iso).getTime()
  if (!Number.isFinite(timestamp)) return 'не в сети'
  const sec = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (sec < 60) return 'был(а) только что'
  const min = Math.floor(sec / 60)
  if (min < 60) return `был(а) ${min} мин назад`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `был(а) ${hr} ч назад`
  const d = new Date(iso)
  const yest = new Date(now)
  yest.setDate(yest.getDate() - 1)
  if (d.toDateString() === yest.toDateString()) return 'был(а) вчера'
  const includeYear = d.getFullYear() !== new Date(now).getFullYear()
  return 'был(а) ' + d.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    ...(includeYear ? { year: 'numeric' as const } : {})
  })
}

// Время сообщения «ЧЧ:ММ».
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

// Подпись разделителя по дате: Сегодня / Вчера / «13 июня 2026 г.».
export function formatDayLabel(iso: string): string {
  const d = new Date(iso)
  const today = new Date()
  const yest = new Date()
  yest.setDate(yest.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Сегодня'
  if (d.toDateString() === yest.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}

// Размер файла: Б / КБ / МБ / ГБ.
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} ГБ`
}

// Относительное «когда»: только что / N мин назад / N ч назад / вчера / «5 июн».
export function formatAgo(iso: string): string {
  const sec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return 'только что'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} мин назад`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} ч назад`
  const d = new Date(iso)
  const y = new Date()
  y.setDate(y.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
}

// Время последнего сообщения в списке диалогов: сегодня — часы, вчера — «Вчера»,
// раньше — «5 июн». now внедряется, чтобы функцию можно было проверить тестом.
export function convoTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const y = new Date(now)
  y.setDate(y.getDate() - 1)
  if (d.toDateString() === now.toDateString()) return formatTime(iso)
  if (d.toDateString() === y.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })
}

// Приветствие на главной по времени суток.
export function greetingWord(now: Date = new Date()): string {
  const h = now.getHours()
  if (h < 5) return 'Доброй ночи'
  if (h < 12) return 'Доброе утро'
  if (h < 18) return 'Добрый день'
  return 'Добрый вечер'
}

// Длительность звонка: «М:СС», а после часа «Ч:ММ:СС».
export function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor(sec / 60) % 60
  const s = sec % 60
  if (h === 0) return `${m}:${String(s).padStart(2, '0')}`
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

// Русское склонение по числу: plural(n, 'участник', 'участника', 'участников').
export function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 10
  const b = n % 100
  if (a === 1 && b !== 11) return one
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return few
  return many
}

// Эмодзи в тексте → картинки Apple-стиля (EmojiImg), остальное — как было.
// big — сообщение целиком из эмодзи, рендерим их крупно.
function withEmoji(text: string, keyPrefix: string, big = false): ReactNode[] {
  const re = emojiRegex()
  const out: ReactNode[] = []
  let last = 0
  let k = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    out.push(createElement(EmojiImg, { key: `${keyPrefix}-em${k++}`, em: m[0], className: big ? 'big' : undefined }))
    last = m.index + m[0].length
  }
  if (last === 0) return [text]
  if (last < text.length) out.push(text.slice(last))
  return out
}

function parseTextWithMarkdown(text: string, keyPrefix: string, bigEmoji = false): ReactNode[] {
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]+`|\*\*[^*]+?\*\*|\*[^*]+?\*|~~[^~]+?~~)/g)
  return parts.flatMap((part, i) => {
    if (part.startsWith('```') && part.endsWith('```')) {
      const inside = part.slice(3, -3)
      const newlineIdx = inside.indexOf('\n')
      const code = newlineIdx !== -1 ? inside.slice(newlineIdx + 1) : inside
      return createElement('code', { key: `${keyPrefix}-${i}`, className: 'msg-code-block' }, code)
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return createElement('code', { key: `${keyPrefix}-${i}`, className: 'msg-code-inline' }, part.slice(1, -1))
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return createElement('strong', { key: `${keyPrefix}-${i}` }, withEmoji(part.slice(2, -2), `${keyPrefix}-${i}`))
    }
    if (part.startsWith('*') && part.endsWith('*')) {
      return createElement('em', { key: `${keyPrefix}-${i}` }, withEmoji(part.slice(1, -1), `${keyPrefix}-${i}`))
    }
    if (part.startsWith('~~') && part.endsWith('~~')) {
      return createElement('span', { key: `${keyPrefix}-${i}`, style: { textDecoration: 'line-through' } }, withEmoji(part.slice(2, -2), `${keyPrefix}-${i}`))
    }
    return withEmoji(part, `${keyPrefix}-${i}`, bigEmoji)
  })
}

// Ссылка на гифку? Такие рендерим инлайн-анимацией вместо ссылки с превью-карточкой:
// .gif — с любого хоста (как og:image в lp-card, картинки по ссылкам уже хотлинкуются),
// .webp — только с известных GIF-CDN (у Klipy маленькие варианты бывают webp-анимацией).
function gifEmbedUrl(raw: string): string | null {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (/\.gif$/i.test(u.pathname)) return raw
    if (/(^|\.)(klipy\.com|klipy\.co|tenor\.com|giphy\.com)$/i.test(u.hostname) && /\.webp$/i.test(u.pathname)) return raw
    return null
  } catch {
    return null
  }
}

// Сообщение целиком из одной гифки/стикера? Такие рендерим без пузыря
// (как в Telegram) — иначе вокруг картинки остаётся цветная рамка сообщения.
export function isGifOnly(text: string): boolean {
  const t = text.trim()
  return !/\s/.test(t) && gifEmbedUrl(t) !== null
}

// Стикеры шлём тем же голым URL, что и гифки, но с меткой #sticker во фрагменте:
// браузер её игнорирует при загрузке картинки, а превью списка диалогов по ней
// отличает «Стикер» от «GIF». Старые сообщения без метки считаем гифкой.
export function markSticker(url: string): string {
  return /#/.test(url) ? url : url + '#sticker'
}

// Сообщение целиком из одного стикера (метка #sticker)? Пузырю добавляется
// класс sticker-only — стикеры рендерим компактнее гифок (как в Telegram).
export function isStickerOnly(text: string): boolean {
  if (!isGifOnly(text)) return false
  try {
    return new URL(text.trim()).hash === '#sticker'
  } catch {
    return false
  }
}

// Однострочное превью последнего сообщения для списков диалогов и уведомлений:
// голая гифка/стикер → короткая подпись вместо длинной ссылки, эмодзи → картинками
// Apple-стиля (в списках раньше показывался системный глиф), остальное — текстом.
export function renderPreview(text: string, keyPrefix = 'pv'): ReactNode[] {
  const t = text.trim()
  if (isGifOnly(t)) {
    let sticker = false
    try {
      sticker = new URL(t).hash === '#sticker'
    } catch {
      /* невалидный URL — просто «GIF» */
    }
    return [sticker ? 'Стикер' : 'GIF']
  }
  return withEmoji(text, keyPrefix)
}

export function LinkPreview({ url, token }: { url: string; token?: string | null }) {
  const [meta, setMeta] = useState<{ title?: string; description?: string; image?: string; site?: string } | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!token) {
      setMeta(null)
      setLoading(false)
      return
    }
    setMeta(null)
    setLoading(true)
    let active = true
    api.getLinkPreview(url, token)
      .then((d) => {
        if (active) {
          setMeta(d)
          setLoading(false)
        }
      })
      .catch(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [url, token])

  if (loading || !meta || (!meta.title && !meta.description)) return null

  return createElement('span', { className: 'lp-card' },
    meta.image && createElement('img', { src: meta.image, alt: '', className: 'lp-image', loading: 'lazy', referrerPolicy: 'no-referrer' }),
    createElement('span', { className: 'lp-content' },
      meta.site && createElement('span', { className: 'lp-site' }, meta.site),
      meta.title && createElement('a', { href: url, target: '_blank', rel: 'noreferrer noopener', className: 'lp-title' }, meta.title),
      meta.description && createElement('span', { className: 'lp-desc' }, meta.description)
    )
  )
}

// Служебные куски текста сообщения: ссылки и упоминания. Вынесено в константу, потому что
// ровно по этим границам текст режет не только отрисовка, но и перевод сообщений
// (lib/translate/segments.ts): переводчику такие куски отдавать нельзя — он расчленит
// <@id> в обычные слова, и упоминание перестанет кликаться. Одно место на оба разбиения,
// чтобы новый вид токена не пришлось помнить дважды.
export const CONTENT_TOKENS = /(https?:\/\/[^\s]+|<@[a-zA-Z0-9_-]+>|<#[a-zA-Z0-9_-]+>|<@&[a-zA-Z0-9_-]+>)/

// Текст сообщения → ReactNode[]: URL → ссылка, <@userId> → подсвеченный @ник, <#channelId> → канал, <@&role> → роль
export function renderContent(
  text: string,
  members?: Map<string, { username: string; displayName?: string | null }>,
  channels?: Map<string, { id: string; name: string; serverId: string }>,
  onUserClick?: (userId: string) => void,
  onChannelClick?: (channelId: string, serverId: string) => void,
  token?: string | null
): ReactNode[] {
  // Сообщение целиком из эмодзи — рендерим их крупно (как в Telegram)
  const bigEmoji = isEmojiOnly(text)
  return text.split(CONTENT_TOKENS).flatMap((part, i) => {
    if (/^https?:\/\//.test(part)) {
      const gif = gifEmbedUrl(part)
      if (gif) {
        // Стикер против гифки различаем по метке #sticker (см. markSticker) — стикеры компактнее.
        let sticker = false
        try {
          sticker = new URL(part).hash === '#sticker'
        } catch {
          /* URL уже прошёл gifEmbedUrl — сюда не попадём */
        }
        // Не ссылка: клик раскрывает гифку в лайтбоксе внутри приложения,
        // а не уводит в браузер/другое окно (важно для Electron и Android).
        return [
          createElement(
            'span',
            {
              key: 'gif-' + i,
              className: sticker ? 'msg-gif-wrap msg-sticker-wrap' : 'msg-gif-wrap',
              onClick: (e: Event) => e.stopPropagation()
            },
            createElement(ChatImage, {
              src: gif,
              alt: sticker ? 'Стикер' : 'GIF',
              className: sticker ? 'msg-gif msg-sticker' : 'msg-gif',
              referrerPolicy: 'no-referrer'
            })
          )
        ]
      }
      return [
        createElement('a', { key: 'link-' + i, href: part, target: '_blank', rel: 'noreferrer noopener', className: 'msg-link', onClick: (e: Event) => e.stopPropagation() }, part),
        createElement(LinkPreview, { key: 'preview-' + i, url: part, token })
      ]
    }
    const m = part.match(/^<@([a-zA-Z0-9_-]+)>$/)
    if (m) {
      const u = members?.get(m[1])
      return [createElement(
        'span',
        {
          key: i,
          className: 'mention',
          style: onUserClick ? { cursor: 'pointer' } : undefined,
          onClick: onUserClick
            ? (e: Event) => {
                e.stopPropagation()
                onUserClick(m[1])
              }
            : undefined
        },
        '@' + (u ? displayOf(u) : 'неизвестный')
      )]
    }
    const c = part.match(/^<#([a-zA-Z0-9_-]+)>$/)
    if (c) {
      const chan = channels?.get(c[1])
      return [createElement(
        'span',
        {
          key: i,
          className: 'mention channel-mention',
          style: onChannelClick && chan ? { cursor: 'pointer' } : undefined,
          onClick: onChannelClick && chan
            ? (e: Event) => {
                e.stopPropagation()
                onChannelClick(chan.id, chan.serverId)
              }
            : undefined
        },
        '#' + (chan ? chan.name : 'удаленный-канал')
      )]
    }
    const r = part.match(/^<@&([a-zA-Z0-9_-]+)>$/)
    if (r) {
      const role = r[1]
      let label = role
      if (role === 'owner') label = 'владелец'
      else if (role === 'admin') label = 'админ'
      else if (role === 'moderator') label = 'модератор'
      else if (role === 'member') label = 'участник'
      return [createElement(
        'span',
        {
          key: i,
          className: 'mention role-mention'
        },
        '@' + label
      )]
    }
    return parseTextWithMarkdown(part, `text-${i}`, bigEmoji)
  })
}

// Когда событие: «Сегодня, 20:00» / «Завтра, 18:00» / «5 июн, 19:00».
export function formatEventWhen(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const tom = new Date()
  tom.setDate(tom.getDate() + 1)
  const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return `Сегодня, ${hm}`
  if (d.toDateString() === tom.toDateString()) return `Завтра, ${hm}`
  return `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}, ${hm}`
}

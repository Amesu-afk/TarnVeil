import { useEffect, useMemo, useRef, useState, type UIEvent } from 'react'
import { EMOJI_CATEGORIES } from '../lib/emoji'
import { loadGifPage, prefetchTrendingMedia } from '../lib/gifSearchCache'
import {
  getFavGifs,
  getFrequentEmojis,
  getFrequentGifs,
  recordEmojiUse,
  recordGifUse,
  toggleFavGif,
  type GifKind,
  type SavedGif,
} from '../lib/mediaPrefs'
import { useAppCtx } from '../app/AppContext'
import { fileUrl } from '../lib/net/api'
import { markSticker } from '../lib/format'
import { useIsMobile } from '../hooks/useIsMobile'
import EmojiImg from './EmojiImg'
import { Icon } from './ui/Icon'

export type MediaTab = 'emoji' | 'gifs' | 'stickers'
export type GifPick = { url: string; title: string; width: number; height: number }

type GifItem = SavedGif

// «Пикер только что использовался/закрылся». На мобилке тап по гифке (или мимо пикера)
// после размонтирования пикера порождает клик по элементу, оказавшемуся под пальцем —
// обычно по сообщению, и у того мгновенно открывалось контекстное меню. Страницы чатов
// проверяют метку в обработчиках меню и глушат такие клики.
const PICKER_CLICK_SHIELD_MS = 450
let lastPickerInteractionAt = 0
export function markMediaPickerInteraction(): void {
  lastPickerInteractionAt = Date.now()
}
export function mediaPickerRecentlyUsed(): boolean {
  return Date.now() - lastPickerInteractionAt < PICKER_CLICK_SHIELD_MS
}

// Единый поповер композера: вкладки Эмодзи | GIF | Стикеры.
// Эмодзи вставляется в текст (пикер не закрывается), гифка/стикер шлётся сразу
// отдельным сообщением. Данные GIF/стикеров — наш /gifs (прокси к Klipy).
// Избранное (звёздочка на плитке) и «часто используемые» живут в localStorage
// на пользователя — см. lib/mediaPrefs.ts.
// Позиционируется абсолютно относительно композера (см. .gif-picker в shell.css).
export default function MediaPicker({
  tab,
  onTabChange,
  onPickEmoji,
  onPickGif,
  onClose,
  mediaEnabled = true,
}: {
  tab: MediaTab
  onTabChange: (tab: MediaTab) => void
  onPickEmoji: (emoji: string) => void
  onPickGif: (gif: GifPick) => void
  onClose: () => void
  // false — только эмодзи (например, при редактировании сообщения слать гифки нельзя)
  mediaEnabled?: boolean
}) {
  const { token, user } = useAppCtx()
  const isMobile = useIsMobile()
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<GifItem[]>([])
  const [hasNext, setHasNext] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [favs, setFavs] = useState<SavedGif[]>([])
  const [frequent, setFrequent] = useState<SavedGif[]>([])
  // Частые эмодзи фиксируем на момент открытия вкладки, чтобы сетка
  // не перестраивалась под руками при каждом клике.
  const [freqEmojis, setFreqEmojis] = useState<string[]>([])
  const pageRef = useRef(1)
  const busyRef = useRef(false)
  // Номер последнего запроса: применяем только его ответ, иначе быстрый набор
  // в поиске перемешал бы результаты пришедших вразнобой страниц.
  const seqRef = useRef(0)

  const kind: GifKind = tab === 'stickers' ? 'stickers' : 'gifs'
  const favIds = useMemo(() => new Set(favs.map((g) => g.id)), [favs])

  useEffect(() => {
    // Пикер только что размонтировали (выбор гифки/клик мимо) — тап, который это вызвал,
    // на мобилке долетает кликом до сообщения, оказавшегося под пальцем. Метку читают
    // обработчики меню сообщений (см. mediaPickerRecentlyUsed).
    return () => markMediaPickerInteraction()
  }, [])

  // На телефоне пикер заменяет экранную клавиатуру. Снимаем фокус с композера
  // сразу после открытия, чтобы WebView закрыл клавиатуру и освободил её место.
  useEffect(() => {
    if (!isMobile) return
    const active = document.activeElement
    if (active instanceof HTMLElement && !rootRef.current?.contains(active)) active.blur()
  }, [isMobile])

  useEffect(() => {
    if (mediaEnabled) prefetchTrendingMedia(token)
  }, [mediaEnabled, token])

  // Клик мимо пикера (по чату, полю ввода и т.п.) закрывает его. Кнопку-смайлик
  // ([data-picker-toggle]) пропускаем — она закрывает сама, иначе клик по ней
  // закрыл бы и тут же снова открыл пикер.
  useEffect(() => {
    function onDocPointerDown(event: PointerEvent) {
      const el = event.target instanceof Element ? event.target : null
      if (!el) return
      if (rootRef.current?.contains(el)) return
      if (el.closest('[data-picker-toggle]')) return
      onCloseRef.current()
    }
    document.addEventListener('pointerdown', onDocPointerDown)
    return () => document.removeEventListener('pointerdown', onDocPointerDown)
  }, [])

  async function load(q: string, page: number, append: boolean) {
    const seq = ++seqRef.current
    busyRef.current = true
    setLoading(true)
    setError('')
    try {
      const res = await loadGifPage(q, page, token, kind)
      if (seq !== seqRef.current) return
      pageRef.current = page
      setItems((prev) => (append ? [...prev, ...res.items] : res.items))
      setHasNext(!!res.hasNext && res.items.length > 0)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(err instanceof Error ? err.message : 'Не удалось загрузить')
      if (!append) setItems([])
      setHasNext(false)
    } finally {
      if (seq === seqRef.current) {
        setLoading(false)
        busyRef.current = false
      }
    }
  }

  // Смена вкладки сбрасывает поиск; дебаунс при наборе; тренды грузим сразу
  useEffect(() => {
    if (tab === 'emoji') {
      setFreqEmojis(getFrequentEmojis(user.id))
      return
    }
    setFavs(getFavGifs(user.id, kind))
    setFrequent(getFrequentGifs(user.id, kind))
    setItems([])
    const timer = setTimeout(() => void load(query.trim(), 1, false), query ? 350 : 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, tab])

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const el = event.currentTarget
    if (!hasNext || busyRef.current) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
      void load(query.trim(), pageRef.current + 1, true)
    }
  }

  function switchTab(next: MediaTab) {
    if (next === tab) return
    // Если пользователь искал GIF и перешёл к стикерам (или обратно), старое
    // поле поиска не должно удерживать мобильную клавиатуру открытой.
    if (isMobile) searchRef.current?.blur()
    setQuery('')
    setHasNext(false)
    onTabChange(next)
  }

  function pickEmoji(em: string) {
    recordEmojiUse(user.id, em)
    onPickEmoji(em)
  }

  function pickGif(gif: GifItem) {
    markMediaPickerInteraction()
    recordGifUse(user.id, kind, gif)
    // Стикер помечаем #sticker в URL, чтобы превью диалога отличало его от гифки;
    // на рендер картинки фрагмент не влияет (браузер отбрасывает его при загрузке).
    const url = kind === 'stickers' ? markSticker(gif.url) : gif.url
    onPickGif({ url, title: gif.title, width: gif.width, height: gif.height })
  }

  function gifCell(gif: GifItem, keyPrefix: string, priority = false) {
    const fav = favIds.has(gif.id)
    return (
      <div className="gif-picker-item" key={keyPrefix + gif.id}>
        <button type="button" className="gif-picker-item-pick" title={gif.title || 'GIF'} onClick={() => pickGif(gif)}>
          <img
            src={gif.preview}
            alt={gif.title || 'GIF'}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding="async"
            width={gif.width || undefined}
            height={gif.height || undefined}
            referrerPolicy="no-referrer"
            onLoad={(event) => {
              event.currentTarget.classList.remove('load-error')
            }}
            onError={(event) => {
              const image = event.currentTarget
              if (!image.dataset.fallback) {
                // Some mobile networks can reach the API but not Klipy's CDN.
                // Retry the same small preview through TarnVeil before falling
                // back to the much heavier full-size GIF.
                image.dataset.fallback = 'proxy'
                image.src = fileUrl(`/gifs/media?url=${encodeURIComponent(gif.preview)}`)
                return
              }
              if (image.dataset.fallback === 'proxy' && gif.preview !== gif.url) {
                image.dataset.fallback = 'full'
                image.src = gif.url
                return
              }
              image.dataset.fallback = 'failed'
              image.classList.add('load-error')
            }}
          />
        </button>
        <button
          type="button"
          className={'gif-picker-fav' + (fav ? ' active' : '')}
          title={fav ? 'Убрать из избранного' : 'В избранное'}
          onClick={() => setFavs(toggleFavGif(user.id, kind, gif))}
        >
          <Icon name="star" size={14} />
        </button>
      </div>
    )
  }

  // Частые без дублей с избранным, чтобы одна плитка не висела в обеих секциях
  const frequentShown = frequent.filter((g) => !favIds.has(g.id))
  const showSections = !query.trim() && (favs.length > 0 || frequentShown.length > 0)

  return (
    <div className={`gif-picker gif-picker-${tab}`} ref={rootRef} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="gif-picker-tabs">
        <button type="button" className={'gif-picker-tab' + (tab === 'emoji' ? ' active' : '')} onClick={() => switchTab('emoji')}>
          Эмодзи
        </button>
        <button
          type="button"
          className={'gif-picker-tab' + (tab === 'gifs' ? ' active' : '')}
          disabled={!mediaEnabled}
          onClick={() => switchTab('gifs')}
        >
          GIF
        </button>
        <button
          type="button"
          className={'gif-picker-tab' + (tab === 'stickers' ? ' active' : '')}
          disabled={!mediaEnabled}
          onClick={() => switchTab('stickers')}
        >
          Стикеры
        </button>
      </div>

      {tab === 'emoji' ? (
        <div className="gif-picker-body">
          {freqEmojis.length > 0 && (
            <div>
              <div className="gif-picker-emoji-cat">Часто используемые</div>
              <div className="gif-picker-emojis">
                {freqEmojis.map((em) => (
                  <button type="button" key={'freq-' + em} className="gif-picker-emoji-btn" onClick={() => pickEmoji(em)}>
                    <EmojiImg em={em} />
                  </button>
                ))}
              </div>
            </div>
          )}
          {EMOJI_CATEGORIES.map((cat) => (
            <div key={cat.name}>
              <div className="gif-picker-emoji-cat">{cat.name}</div>
              <div className="gif-picker-emojis">
                {cat.emojis.map((em) => (
                  <button type="button" key={em} className="gif-picker-emoji-btn" onClick={() => pickEmoji(em)}>
                    <EmojiImg em={em} />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <>
          <input
            ref={searchRef}
            className="gif-picker-search"
            value={query}
            autoFocus={!isMobile}
            placeholder={tab === 'stickers' ? 'Поиск стикеров…' : 'Поиск гифок…'}
            onChange={(event) => setQuery(event.target.value)}
            // Enter не должен отправлять форму композера, внутри которой открыт пикер
            onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
          />
          <div className="gif-picker-body" onScroll={onScroll}>
            {showSections && favs.length > 0 && (
              <>
                <div className="gif-picker-emoji-cat">Избранные</div>
                <div className="gif-picker-grid">{favs.map((g, index) => gifCell(g, 'fav-', index < 4))}</div>
              </>
            )}
            {showSections && frequentShown.length > 0 && (
              <>
                <div className="gif-picker-emoji-cat">Часто используемые</div>
                <div className="gif-picker-grid">{frequentShown.map((g, index) => gifCell(g, 'freq-', favs.length === 0 && index < 4))}</div>
              </>
            )}
            {showSections && items.length > 0 && <div className="gif-picker-emoji-cat">Популярные</div>}
            {items.length > 0 && <div className="gif-picker-grid">{items.map((g, index) => gifCell(g, '', !showSections && index < 6))}</div>}
            {loading && <div className="gif-picker-state">Загрузка…</div>}
            {!loading && error && <div className="gif-picker-state error">{error}</div>}
            {!loading && !error && items.length === 0 && !showSections && <div className="gif-picker-state">Ничего не нашлось</div>}
          </div>
        </>
      )}
    </div>
  )
}

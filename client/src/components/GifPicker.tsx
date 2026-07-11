import { useEffect, useRef, useState, type UIEvent } from 'react'
import { api } from '../lib/api'
import { useAppCtx } from '../app/AppContext'

export type GifPick = { url: string; title: string; width: number; height: number }

type GifItem = { id: string; title: string; url: string; preview: string; width: number; height: number }

// Поповер поиска гифок (данные — наш /gifs, серверный прокси к Klipy).
// Открывается кнопкой GIF в композере; клик по гифке сразу отправляет её сообщением.
// Позиционируется абсолютно относительно композера (см. .gif-picker в shell.css).
export default function GifPicker({ onPick, onClose }: { onPick: (gif: GifPick) => void; onClose: () => void }) {
  const { token } = useAppCtx()
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<GifItem[]>([])
  const [hasNext, setHasNext] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const pageRef = useRef(1)
  const busyRef = useRef(false)
  // Номер последнего запроса: применяем только его ответ, иначе быстрый набор
  // в поиске перемешал бы результаты пришедших вразнобой страниц.
  const seqRef = useRef(0)

  async function load(q: string, page: number, append: boolean) {
    const seq = ++seqRef.current
    busyRef.current = true
    setLoading(true)
    setError('')
    try {
      const res = await api.searchGifs(q, page, token)
      if (seq !== seqRef.current) return
      pageRef.current = page
      setItems((prev) => (append ? [...prev, ...res.items] : res.items))
      setHasNext(!!res.hasNext && res.items.length > 0)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(err instanceof Error ? err.message : 'Не удалось загрузить гифки')
      if (!append) setItems([])
      setHasNext(false)
    } finally {
      if (seq === seqRef.current) {
        setLoading(false)
        busyRef.current = false
      }
    }
  }

  // Дебаунс поиска; при открытии сразу грузим трендовые
  useEffect(() => {
    const timer = setTimeout(() => void load(query.trim(), 1, false), query ? 350 : 0)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const el = event.currentTarget
    if (!hasNext || busyRef.current) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) {
      void load(query.trim(), pageRef.current + 1, true)
    }
  }

  return (
    <div className="gif-picker">
      <input
        className="gif-picker-search"
        value={query}
        autoFocus
        placeholder="Поиск гифок…"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
          // Enter не должен отправлять форму композера, внутри которой открыт пикер
          if (event.key === 'Enter') event.preventDefault()
        }}
      />
      <div className="gif-picker-body" onScroll={onScroll}>
        {items.length > 0 && (
          <div className="gif-picker-grid">
            {items.map((gif) => (
              <button
                type="button"
                key={gif.id}
                className="gif-picker-item"
                title={gif.title || 'GIF'}
                onClick={() => onPick({ url: gif.url, title: gif.title, width: gif.width, height: gif.height })}
              >
                <img src={gif.preview} alt={gif.title || 'GIF'} loading="lazy" referrerPolicy="no-referrer" />
              </button>
            ))}
          </div>
        )}
        {loading && <div className="gif-picker-state">Загрузка…</div>}
        {!loading && error && <div className="gif-picker-state error">{error}</div>}
        {!loading && !error && items.length === 0 && <div className="gif-picker-state">Ничего не нашлось</div>}
      </div>
      <div className="gif-picker-note">Поиск гифок — KLIPY</div>
    </div>
  )
}

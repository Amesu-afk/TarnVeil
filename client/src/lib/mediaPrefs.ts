// Локальные предпочтения медиа-пикера: избранные гифки/стикеры и частота
// использования (эмодзи/гифки/стикеры). Живут в localStorage отдельно на
// пользователя — серверу об этом знать не нужно, при смене устройства список
// начинается заново.

export type SavedGif = { id: string; title: string; url: string; preview: string; width: number; height: number }
export type GifKind = 'gifs' | 'stickers'

type FreqEntry<T> = { item: T; n: number; t: number }

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // приватный режим или квота — просто живём без избранного
  }
}

const favKey = (uid: string, kind: GifKind) => `tv:media:fav:${kind}:${uid}`
const freqKey = (uid: string, kind: GifKind | 'emoji') => `tv:media:freq:${kind}:${uid}`

export function getFavGifs(uid: string, kind: GifKind): SavedGif[] {
  return read<SavedGif[]>(favKey(uid, kind)) ?? []
}

// Добавляет/убирает из избранного; возвращает новый список (новые — в начале).
export function toggleFavGif(uid: string, kind: GifKind, gif: SavedGif): SavedGif[] {
  const cur = getFavGifs(uid, kind)
  const next = cur.some((g) => g.id === gif.id) ? cur.filter((g) => g.id !== gif.id) : [gif, ...cur].slice(0, 100)
  write(favKey(uid, kind), next)
  return next
}

export function recordGifUse(uid: string, kind: GifKind, gif: SavedGif) {
  const key = freqKey(uid, kind)
  const cur = read<FreqEntry<SavedGif>[]>(key) ?? []
  const found = cur.find((e) => e.item.id === gif.id)
  if (found) {
    found.n++
    found.t = Date.now()
    found.item = gif
  } else {
    cur.push({ item: gif, n: 1, t: Date.now() })
  }
  cur.sort((a, b) => b.n - a.n || b.t - a.t)
  write(key, cur.slice(0, 60))
}

export function getFrequentGifs(uid: string, kind: GifKind, limit = 12): SavedGif[] {
  return (read<FreqEntry<SavedGif>[]>(freqKey(uid, kind)) ?? []).slice(0, limit).map((e) => e.item)
}

export function recordEmojiUse(uid: string, em: string) {
  const key = freqKey(uid, 'emoji')
  const cur = read<FreqEntry<string>[]>(key) ?? []
  const found = cur.find((e) => e.item === em)
  if (found) {
    found.n++
    found.t = Date.now()
  } else {
    cur.push({ item: em, n: 1, t: Date.now() })
  }
  cur.sort((a, b) => b.n - a.n || b.t - a.t)
  write(key, cur.slice(0, 48))
}

export function getFrequentEmojis(uid: string, limit = 24): string[] {
  return (read<FreqEntry<string>[]>(freqKey(uid, 'emoji')) ?? []).slice(0, limit).map((e) => e.item)
}

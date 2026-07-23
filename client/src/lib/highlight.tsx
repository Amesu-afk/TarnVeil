import type { ReactNode } from 'react'

// Подсветка совпадений поиска внутри текста сообщения. Запрос уже приведён к нижнему
// регистру вызывающей стороной; сравнение регистронезависимое, а в результат идут
// куски ИСХОДНОГО текста — подсветка не должна менять регистр самого сообщения.
export function highlight(text: string, q: string): ReactNode {
  const lower = text.toLowerCase()
  const out: ReactNode[] = []
  let i = 0
  let k = 0
  let idx = lower.indexOf(q, i)
  while (idx !== -1) {
    if (idx > i) out.push(text.slice(i, idx))
    out.push(
      <mark className="ms-hl" key={k++}>
        {text.slice(idx, idx + q.length)}
      </mark>
    )
    i = idx + q.length
    idx = lower.indexOf(q, i)
  }
  if (i < text.length) out.push(text.slice(i))
  return out
}

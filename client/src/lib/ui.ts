// Общие UI-хелперы для нового интерфейса.
// avatarColor/initial — 1-в-1 как в Chat.tsx, чтобы цвета аватаров совпадали во всём приложении.

export function avatarColor(name?: string | null): string {
  const s = name || '?'
  let hash = 0
  for (let i = 0; i < s.length; i++) hash = s.charCodeAt(i) + ((hash << 5) - hash)
  return `hsl(${Math.abs(hash) % 360}, 60%, 50%)`
}

export function initial(name?: string | null): string {
  const s = (name || '?').trim()
  return (s.slice(0, 1) || '?').toUpperCase()
}

// Склейка классов с отбрасыванием пустых: cx('a', cond && 'b', undefined) → "a b"
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

// Копирование текста в буфер обмена с запасным путём. navigator.clipboard есть только в
// безопасном контексте (https/localhost) — в упакованном Electron (file://) и на нативной
// Android-сборке (https://localhost внутри WebView) он может отсутствовать или бросать
// исключение. В таких случаях откатываемся на старый execCommand через скрытую textarea.
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* провалимся на execCommand ниже */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

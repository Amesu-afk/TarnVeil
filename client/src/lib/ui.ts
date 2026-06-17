// Общие UI-хелперы для нового интерфейса.
// avatarColor/initial — 1-в-1 как в Chat.tsx, чтобы цвета аватаров совпадали во всём приложении.

export function avatarColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash)
  return `hsl(${Math.abs(hash) % 360}, 60%, 50%)`
}

export function initial(name: string): string {
  return name.slice(0, 1).toUpperCase()
}

// Склейка классов с отбрасыванием пустых: cx('a', cond && 'b', undefined) → "a b"
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

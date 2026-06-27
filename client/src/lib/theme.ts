// Тема оформления: пользователь выбирает АКЦЕНТНЫЙ цвет всего интерфейса.
// Переопределяем CSS-переменные акцента на documentElement (=:root) инлайн-стилем —
// от --accent наследуются --brand/--brand-soft/--brand-hover и т.д. (см. tokens.css),
// поэтому меняется вся «расцветка»: кнопки, активные пункты, подсветки, логотип.

export interface AccentTheme {
  id: string
  name: string
  hex: string
}

// Палитра пресетов (первый — дефолтный фиолетовый, как в базовой теме).
// Тона приглушённые (ниже насыщенность, выше светлота) — мягче для глаз, чем чистые tailwind-500.
export const ACCENT_THEMES: AccentTheme[] = [
  { id: 'violet', name: 'Фиолетовый', hex: '#8b7fe0' },
  { id: 'indigo', name: 'Индиго', hex: '#7a86dd' },
  { id: 'blue', name: 'Голубой', hex: '#5fa0d8' },
  { id: 'teal', name: 'Бирюзовый', hex: '#54b3a6' },
  { id: 'green', name: 'Зелёный', hex: '#67ba85' },
  { id: 'amber', name: 'Оранжевый', hex: '#e0a866' },
  { id: 'pink', name: 'Розовый', hex: '#dd87b0' },
  { id: 'red', name: 'Красный', hex: '#df8088' },
]

const STORAGE_KEY = 'accentTheme'
const DEFAULT_ID = 'violet'

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const n = parseInt(full, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${a})`
}
// Смешать с чёрным (p<0 — темнее) или белым (p>0 — светлее), |p| в долях [0..1]
function shade(hex: string, p: number): string {
  const [r, g, b] = hexToRgb(hex)
  const t = p < 0 ? 0 : 255
  const f = Math.abs(p)
  const mix = (c: number) => Math.round((t - c) * f + c)
  const hx = (c: number) => c.toString(16).padStart(2, '0')
  return `#${hx(mix(r))}${hx(mix(g))}${hx(mix(b))}`
}

export function getThemeId(): string {
  try {
    const id = localStorage.getItem(STORAGE_KEY)
    if (id && ACCENT_THEMES.some((t) => t.id === id)) return id
  } catch {
    /* приватный режим — игнор */
  }
  return DEFAULT_ID
}

export function applyTheme(id: string): void {
  const t = ACCENT_THEMES.find((x) => x.id === id) || ACCENT_THEMES[0]
  const s = document.documentElement.style
  s.setProperty('--accent', t.hex)
  s.setProperty('--accent-hover', shade(t.hex, -0.14))
  s.setProperty('--accent-soft', rgba(t.hex, 0.14))
  s.setProperty('--brand-ring', rgba(t.hex, 0.45))
  s.setProperty('--brand-glow', rgba(t.hex, 0.4))
  s.setProperty('--brand-grad', `linear-gradient(135deg, ${shade(t.hex, 0.12)}, ${t.hex})`)
  try {
    localStorage.setItem(STORAGE_KEY, t.id)
  } catch {
    /* приватный режим — тема не сохранится между сессиями */
  }
}

// Применить сохранённую тему на старте (вызывается в main.tsx до рендера — без мигания)
export function initTheme(): void {
  applyTheme(getThemeId())
}

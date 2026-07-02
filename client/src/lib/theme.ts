// Тема оформления: пользователь выбирает АКЦЕНТНЫЙ цвет всего интерфейса — либо один из
// пресетов, либо любой цвет через нативную палитру (input[type=color]). Переопределяем
// CSS-переменные акцента на documentElement (=:root) инлайн-стилем — от --accent
// наследуются --brand/--brand-soft/--brand-hover и т.д. (см. tokens.css), поэтому
// меняется вся «расцветка»: кнопки, активные пункты, подсветки, логотип.

export interface AccentTheme {
  id: string
  name: string
  hex: string
}

// Пресеты для быстрого выбора (первый — дефолтный фиолетовый, как в базовой теме).
// Тона приглушённые (ниже насыщенность, выше светлота) — мягче для глаз, чем чистые tailwind-500.
// Кроме пресетов доступен произвольный цвет (см. applyAccentColor) — пресеты лишь ярлыки.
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

// Храним сам цвет (hex), а не id пресета — так работает и произвольный цвет из палитры.
const STORAGE_KEY = 'accentColor'
const LEGACY_STORAGE_KEY = 'accentTheme' // старый формат (id пресета) — читаем один раз для миграции
const DEFAULT_HEX = ACCENT_THEMES[0].hex

function isHex(v: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(v)
}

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

export function getAccentColor(): string {
  try {
    const hex = localStorage.getItem(STORAGE_KEY)
    if (hex && isHex(hex)) return hex
    // Миграция со старого формата (хранился id пресета, а не сам цвет)
    const legacyId = localStorage.getItem(LEGACY_STORAGE_KEY)
    const legacy = legacyId && ACCENT_THEMES.find((t) => t.id === legacyId)
    if (legacy) return legacy.hex
  } catch {
    /* приватный режим — игнор */
  }
  return DEFAULT_HEX
}

export function applyAccentColor(hex: string): void {
  if (!isHex(hex)) return
  const s = document.documentElement.style
  s.setProperty('--accent', hex)
  s.setProperty('--accent-hover', shade(hex, -0.14))
  s.setProperty('--accent-soft', rgba(hex, 0.14))
  s.setProperty('--brand-ring', rgba(hex, 0.45))
  s.setProperty('--brand-glow', rgba(hex, 0.22))
  s.setProperty('--brand-grad', `linear-gradient(135deg, ${shade(hex, 0.12)}, ${hex})`)
  try {
    localStorage.setItem(STORAGE_KEY, hex)
  } catch {
    /* приватный режим — тема не сохранится между сессиями */
  }
}

// Применить сохранённую тему на старте (вызывается в main.tsx до рендера — без мигания)
export function initTheme(): void {
  applyAccentColor(getAccentColor())
}

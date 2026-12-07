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
  { id: 'violet', name: 'Фиолетовый', hex: '#6b4ed6' },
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
const LEGACY_VIOLET_HEXES = new Set(['#7c5cff', '#8b7fe0'])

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
// Осветление: подмешиваем белый. Нужно для акцента в роли ЦВЕТА ТЕКСТА.
function lighten(hex: string, whiteWeight: number): string {
  const [r, g, b] = hexToRgb(hex)
  const mix = (c: number) => Math.round(c * (1 - whiteWeight) + 255 * whiteWeight)
  const hx = (c: number) => c.toString(16).padStart(2, '0')
  return `#${hx(mix(r))}${hx(mix(g))}${hx(mix(b))}`
}
// Приглушение: подмешиваем нейтральный серый (--offline из tokens.css). Чистый акцент
// на кнопках светился неоном рядом с остальным интерфейсом; weight — доля акцента.
const MUTE_GRAY: [number, number, number] = [0x6a, 0x6e, 0x7b]
function mute(hex: string, weight: number): string {
  const [r, g, b] = hexToRgb(hex)
  const mix = (c: number, gray: number) => Math.round(c * weight + gray * (1 - weight))
  const hx = (c: number) => c.toString(16).padStart(2, '0')
  return `#${hx(mix(r, MUTE_GRAY[0]))}${hx(mix(g, MUTE_GRAY[1]))}${hx(mix(b, MUTE_GRAY[2]))}`
}
// Одинаковый сдвиг RGB-каналов сохраняет насыщенность лучше, чем смешивание с
// белым/чёрным, и даёт спокойный вертикальный градиент как на референсе.
function shiftChannels(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex)
  const shift = (c: number) => Math.max(0, Math.min(255, c + amount))
  const hx = (c: number) => c.toString(16).padStart(2, '0')
  return `#${hx(shift(r))}${hx(shift(g))}${hx(shift(b))}`
}

// --- Светлый/тёмный/системный режим ---
// База в CSS тёмная (:root), светлые значения — в :root[data-theme="light"] (tokens.css).
// data-theme всегда содержит РАЗРЕШЁННЫЙ режим (dark|light); 'system' хранится только
// как предпочтение и разрешается через prefers-color-scheme.
export type ThemeMode = 'dark' | 'light' | 'system'
export type ResolvedThemeMode = 'dark' | 'light'
const MODE_KEY = 'themeMode'
const SYSTEM_QUERY = '(prefers-color-scheme: light)'

function systemPrefersLight(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.(SYSTEM_QUERY).matches === true
}

export function getThemeMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(MODE_KEY)
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
  } catch {
    /* приватный режим */
  }
  // По умолчанию следуем системе, как современные мессенджеры.
  return 'system'
}

export function resolvedThemeMode(mode: ThemeMode): ResolvedThemeMode {
  if (mode !== 'system') return mode
  return systemPrefersLight() ? 'light' : 'dark'
}

export function applyThemeMode(mode: ThemeMode): void {
  const resolved = resolvedThemeMode(mode)
  document.documentElement.setAttribute('data-theme', resolved)
  // Нативные контролы (скроллбары, поля, date-picker) должны совпадать с темой.
  document.documentElement.style.colorScheme = resolved
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#f6f7fb' : '#171719')
  // Пересчитываем акцент: часть его производных зависит от режима (--brand-text
  // на тёмном фоне осветляется). Без этого переключение темы оставляло бы
  // инлайновое значение от прежнего режима — ссылки блёкли или наоборот резали.
  applyAccentColor(getAccentColor())
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    /* приватный режим — не сохранится между сессиями */
  }
}

export function getAccentColor(): string {
  try {
    const hex = localStorage.getItem(STORAGE_KEY)
    if (hex && isHex(hex)) {
      const normalized = hex.toLowerCase()
      if (LEGACY_VIOLET_HEXES.has(normalized)) {
        localStorage.setItem(STORAGE_KEY, DEFAULT_HEX)
        return DEFAULT_HEX
      }
      return hex
    }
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
  const light = shiftChannels(hex, 8)
  const lighter = shiftChannels(hex, 14)
  const dark = shiftChannels(hex, -18)
  const hover = shiftChannels(hex, 6)
  const [r, g, b] = hexToRgb(hex)
  const perceivedLightness = (r * 299 + g * 587 + b * 114) / 1000
  const s = document.documentElement.style
  s.setProperty('--accent', hex)
  s.setProperty('--accent-hover', shiftChannels(hex, -12))
  s.setProperty('--accent-soft', rgba(hex, 0.12))
  s.setProperty('--brand-ring', rgba(hex, 0.34))
  s.setProperty('--brand-glow', rgba(hex, 0.18))
  s.setProperty('--brand-bg-glow', rgba(hex, 0.14))
  s.setProperty('--brand-bg-tint', rgba(hex, 0.09))
  s.setProperty('--brand-bg-tint-soft', rgba(hex, 0.055))
  s.setProperty('--brand-bg-glow-light', rgba(hex, 0.08))
  s.setProperty('--brand-bg-tint-light', rgba(hex, 0.045))
  // Заливка главных кнопок — приглушённая (см. mute). Тени без цветного свечения.
  s.setProperty('--brand-grad', `linear-gradient(180deg, ${mute(light, 0.62)} 0%, ${mute(dark, 0.62)} 100%)`)
  s.setProperty('--brand-grad-hover', `linear-gradient(180deg, ${mute(lighter, 0.8)} 0%, ${mute(hover, 0.8)} 100%)`)
  s.setProperty('--brand-control-border', rgba(mute(hex, 0.5), 0.9))
  s.setProperty('--brand-control-shadow', '0 2px 6px rgba(0, 0, 0, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.12)')
  s.setProperty(
    '--brand-control-shadow-hover',
    '0 4px 10px rgba(0, 0, 0, 0.26), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
  )
  s.setProperty('--brand-contrast', perceivedLightness > 168 ? '#141827' : '#fff')
  // Акцент для текста и ссылок (см. --brand-text в tokens.css): на тёмной теме
  // осветляем, на светлой оставляем как есть — иначе ссылка сливается с фоном.
  const lightMode = document.documentElement.getAttribute('data-theme') === 'light'
  s.setProperty('--brand-text', lightMode ? hex : lighten(hex, 0.38))
  try {
    localStorage.setItem(STORAGE_KEY, hex)
  } catch {
    /* приватный режим — тема не сохранится между сессиями */
  }
}

// Применить сохранённую тему на старте (вызывается в main.tsx до рендера — без мигания)
export function initTheme(): void {
  applyThemeMode(getThemeMode())
  // Смена системной темы применяется сразу, если выбран режим «Системная».
  try {
    window.matchMedia(SYSTEM_QUERY).addEventListener('change', () => {
      if (getThemeMode() === 'system') applyThemeMode('system')
    })
  } catch {
    /* старый WebView без addEventListener у MediaQueryList */
  }
}

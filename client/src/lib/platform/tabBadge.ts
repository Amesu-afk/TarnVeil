import { translateForCurrentLanguage } from '../../i18n/LanguageProvider'

// Непрочитанное видно, даже когда вкладка не на виду: счётчик в её заголовке и точка
// на значке сайта. Это замена уведомлениям браузера — системную плашку ОС мы намеренно
// не показываем (см. lib/webPush), а знать о сообщении всё равно надо.
//
// Заголовок читается в списке вкладок и в панели задач, значок — когда от вкладки
// осталась одна иконка. Поэтому меняем оба.

// Заголовок берём тот, что стоит в разметке, а не придуманный: там осмысленная
// подпись для поиска, и терять её из-за счётчика незачем.
const BASE_TITLE = typeof document === 'undefined' ? '' : document.title
const ICON_SIZE = 64

let originals: { link: HTMLLinkElement; href: string }[] | null = null
let painted: number | null = null

// Значков в разметке несколько (ico + png разных размеров), и браузер выбирает сам.
// Поэтому подменяем ВСЕ: подмена одного давала бы точку через раз.
function iconLinks(): { link: HTMLLinkElement; href: string }[] {
  if (typeof document === 'undefined') return []
  if (originals) return originals
  const found = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'))
  if (found.length === 0) {
    const link = document.createElement('link')
    link.rel = 'icon'
    link.href = '/favicon-192.png'
    document.head.appendChild(link)
    found.push(link)
  }
  originals = found.map((link) => ({ link, href: link.getAttribute('href') || '' }))
  return originals
}

// Значок с красной точкой рисуем сами: держать в проекте вторую картинку на каждый
// случай («есть непрочитанное») — лишний файл, который легко забыть обновить.
async function paintBadge(count: number): Promise<string | null> {
  try {
    const source = new Image()
    source.src = '/favicon-192.png'
    await source.decode()

    const canvas = document.createElement('canvas')
    canvas.width = ICON_SIZE
    canvas.height = ICON_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(source, 0, 0, ICON_SIZE, ICON_SIZE)

    const r = ICON_SIZE * 0.3
    const cx = ICON_SIZE - r - 2
    const cy = r + 2
    // Обводка цветом фона отделяет точку от самого значка на любой теме
    ctx.beginPath()
    ctx.arc(cx, cy, r + 3, 0, Math.PI * 2)
    ctx.fillStyle = '#12131a'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fillStyle = '#f0436a'
    ctx.fill()

    if (count > 0) {
      ctx.fillStyle = '#fff'
      ctx.font = `bold ${count > 9 ? 20 : 26}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(count > 9 ? '9+' : String(count), cx, cy + 1)
    }
    return canvas.toDataURL('image/png')
  } catch {
    // Значок не нарисовался — счётчик в заголовке всё равно остаётся.
    return null
  }
}

/** Показать «есть непрочитанное» в заголовке вкладки и на её значке. */
export function setTabBadge(count: number): void {
  if (typeof document === 'undefined') return
  const safe = Math.max(0, Math.floor(count))
  const baseTitle = translateForCurrentLanguage(BASE_TITLE)
  const nextTitle = safe > 0 ? `(${safe > 99 ? '99+' : safe}) ${baseTitle}` : baseTitle
  if (painted === safe && document.title === nextTitle) return
  painted = safe

  document.title = nextTitle

  const links = iconLinks()
  if (links.length === 0) return
  if (safe === 0) {
    for (const { link, href } of links) if (href) link.href = href
    return
  }
  void paintBadge(safe).then((href) => {
    // Пока рисовали, непрочитанное могли успеть прочитать — не возвращаем точку назад.
    if (!href || painted !== safe) return
    for (const { link } of links) link.href = href
  })
}

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Порядок слоёв у модалок. Проверяем по стилям, а не рендером: jsdom не считает
// раскладку и z-index, поэтому такая поломка тестами до сих пор не ловилась —
// а стоила она молчаливо неработающей смены аватара во всём приложении.
//
// Что было: оверлей настроек подняли до 220 (чтобы окно не уходило под экран
// звонка), а подгонка аватара осталась на базовых 100. Её открывают ИЗ настроек,
// поэтому кнопка «Применить и загрузить» оказалась под ними, клик уходил в кнопку
// настроек под низом, и аватар просто не ставился — без единого сообщения об ошибке.

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')

// Слои живут в токенах (design/tokens.css): правило может ссылаться на var(--z-*),
// поэтому тест обязан их разрешать, а не ждать голое число.
const tokens = new Map<string, number>()
for (const match of read('../design/tokens.css').matchAll(/(--z-[\w-]+):\s*(\d+);/g)) {
  tokens.set(match[1], Number(match[2]))
}

/** z-index правила с ровно таким селектором. */
function layerOf(css: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`${escaped}\\s*\\{[^}]*?z-index:\\s*(?:var\\((--z-[\\w-]+)\\)|(-?\\d+))`, 's').exec(css)
  if (!match) throw new Error(`нет правила z-index для «${selector}»`)
  if (match[1]) {
    const value = tokens.get(match[1])
    if (value === undefined) throw new Error(`нет токена ${match[1]}`)
    return value
  }
  return Number(match[2])
}

describe('порядок слоёв у вложенных модалок', () => {
  const shell = read('./shell.css')
  const mobile = read('./mobile.css')

  it('подгонка аватара выше настроек, из которых её открывают', () => {
    expect(layerOf(shell, '.ui-modal-overlay.avatar-crop-overlay')).toBeGreaterThan(
      layerOf(shell, '.ui-modal-overlay.settings-overlay'),
    )
  })

  it('на мобилке порядок такой же', () => {
    // Правило `.app-root.mobile .ui-modal-overlay` специфичнее одиночных
    // `.ui-modal-overlay.<что-то>` и без этих двух правил сравняло бы их,
    // оставив порядок на волю разметки.
    expect(layerOf(mobile, '.app-root.mobile .ui-modal-overlay.avatar-crop-overlay')).toBeGreaterThan(
      layerOf(mobile, '.app-root.mobile .ui-modal-overlay.settings-overlay'),
    )
  })

  it('настройки выше экрана звонка — то, ради чего их и поднимали', () => {
    expect(layerOf(shell, '.ui-modal-overlay.settings-overlay')).toBeGreaterThan(
      layerOf(read('../shell/call.css'), '.cs-mobile'),
    )
  })

  it('входящий звонок доступен поверх настроек и подгонки аватара', () => {
    expect(layerOf(shell, '.ui-modal-overlay.incall-overlay')).toBeGreaterThan(
      layerOf(shell, '.ui-modal-overlay.avatar-crop-overlay'),
    )
  })

  it('окно обрезки просит себе этот слой', () => {
    // Стили без класса на разметке бесполезны: связь между ними ничем не держится.
    expect(read('../components/AvatarCropModal.tsx')).toContain(
      'overlayClassName="avatar-crop-overlay"',
    )
  })
})

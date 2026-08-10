// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Счётчик непрочитанного в заголовке вкладки — замена уведомлениям браузера. Если он
// врёт или не гаснет, человек либо не узнает о сообщении, либо будет видеть «(3)» на
// прочитанной переписке и перестанет ему верить.

async function load() {
  return import('./tabBadge')
}

beforeEach(() => {
  vi.resetModules()
  document.head.innerHTML = '<link rel="icon" href="/favicon.ico"><link rel="icon" href="/favicon-192.png">'
  document.title = 'TarnVeil — мессенджер и сообщества'
})

describe('счётчик во вкладке', () => {
  it('показывает число непрочитанных перед названием', async () => {
    const { setTabBadge } = await load()
    setTabBadge(3)
    expect(document.title).toBe('(3) TarnVeil — мессенджер и сообщества')
  })

  it('сохраняет исходное название, а не подменяет его своим', async () => {
    const { setTabBadge } = await load()
    setTabBadge(1)
    setTabBadge(0)
    // Название из разметки осмысленное (его читают в поиске) — терять его нельзя
    expect(document.title).toBe('TarnVeil — мессенджер и сообщества')
  })

  it('большое число не растягивает заголовок', async () => {
    const { setTabBadge } = await load()
    setTabBadge(250)
    expect(document.title).toBe('(99+) TarnVeil — мессенджер и сообщества')
  })

  it('прочитали всё — значки возвращаются к исходным', async () => {
    const { setTabBadge } = await load()
    setTabBadge(2)
    setTabBadge(0)
    const hrefs = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')).map((l) => l.getAttribute('href'))
    expect(hrefs).toEqual(['/favicon.ico', '/favicon-192.png'])
  })

  it('отрицательное и дробное не ломают заголовок', async () => {
    const { setTabBadge } = await load()
    setTabBadge(-5)
    expect(document.title).toBe('TarnVeil — мессенджер и сообщества')
    setTabBadge(2.7)
    expect(document.title).toBe('(2) TarnVeil — мессенджер и сообщества')
  })
})

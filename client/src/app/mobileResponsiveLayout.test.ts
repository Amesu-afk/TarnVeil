import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

function read(relativePath: string) {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')
}

describe('mobile responsive layout safeguards', () => {
  it('keeps the DM identity inside the space left by the header actions', () => {
    const css = read('./mobile.css')

    expect(css).toMatch(/\.app-root\.mobile \.ms-dlg-meta\s*\{[^}]*overflow:\s*hidden/s)
    expect(css).toMatch(/\.app-root\.mobile \.ms-dlg-name,[\s\S]*?text-overflow:\s*ellipsis/)
    expect(css).toMatch(/@media \(max-width: 400px\)[\s\S]*?\.ms-dlg-actions \.ms-icon-btn\s*\{[^}]*width:\s*36px/s)
  })

  it('expands a lone online friend into a compact full-width row', () => {
    const css = read('../pages/mobile/friends.mobile.css')

    expect(css).toMatch(/\.mf-oc:only-child\s*\{[^}]*width:\s*min\(calc\(100vw/s)
    expect(css).toMatch(/\.mf-oc:only-child\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\) auto/s)
    expect(css).toMatch(/@media \(max-width: 359px\)[\s\S]*?grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/)
  })
})

import { describe, expect, it } from 'vitest'
import pkg from '../../package.json'
import { CHANGELOG } from './changelog'

// История версий заполняется руками при релизе, поэтому её и стережём тестом:
// молча разъехавшаяся версия или пустой релиз видны пользователю во вкладке
// «Что нового», а по коду это заметить нечем.
describe('CHANGELOG', () => {
  it('не содержит повторов версий', () => {
    const versions = CHANGELOG.map((r) => r.version)
    expect(new Set(versions).size).toBe(versions.length)
  })

  it('хранит записи от новых к старым', () => {
    const rank = (v: string) => {
      const [major = 0, minor = 0, patch = 0] = v.split('.').map(Number)
      return major * 1_000_000 + minor * 1_000 + patch
    }
    for (let i = 1; i < CHANGELOG.length; i++) {
      expect(rank(CHANGELOG[i - 1].version)).toBeGreaterThan(rank(CHANGELOG[i].version))
    }
  })

  it('у каждого релиза есть номер X.Y.Z, дата ГГГГ-ММ-ДД и хотя бы один пункт', () => {
    for (const rel of CHANGELOG) {
      expect(rel.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(rel.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(rel.notes.length).toBeGreaterThan(0)
      for (const note of rel.notes) expect(note.trim()).not.toBe('')
    }
  })

  it('описывает версию, которая сейчас собирается', () => {
    // Забыли дописать релиз в историю — тест падает до деплоя, а не после.
    expect(CHANGELOG.map((r) => r.version)).toContain(pkg.version)
  })
})

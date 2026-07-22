import { describe, expect, it } from 'vitest'
import { banActive, banMessage } from './ban'

// Бан проверяется на каждом запросе (requireActiveUser) и при подключении к SFU,
// поэтому важны именно границы: бессрочный, истёкший, ещё не истёкший.

const minutes = (n: number) => new Date(Date.now() + n * 60_000)

describe('banActive', () => {
  it('без отметки о бане пользователь не забанен', () => {
    expect(banActive({ bannedAt: null, bannedUntil: null })).toBe(false)
    // Срок в будущем сам по себе ничего не значит, если бан не выставлен.
    expect(banActive({ bannedAt: null, bannedUntil: minutes(60) })).toBe(false)
  })

  it('бан без срока — бессрочный и всегда активен', () => {
    expect(banActive({ bannedAt: new Date(), bannedUntil: null })).toBe(true)
  })

  it('бан со сроком в будущем активен', () => {
    expect(banActive({ bannedAt: new Date(), bannedUntil: minutes(1) })).toBe(true)
  })

  // Истёкший бан снимается «лениво», без отдельной чистки: строка в БД остаётся,
  // но доступ восстанавливается сам.
  it('истёкший бан считается снятым', () => {
    expect(banActive({ bannedAt: minutes(-120), bannedUntil: minutes(-1) })).toBe(false)
  })

  it('момент истечения уже означает свободу', () => {
    const now = new Date()
    expect(banActive({ bannedAt: minutes(-60), bannedUntil: new Date(now.getTime() - 1) })).toBe(false)
  })
})

describe('banMessage', () => {
  it('бессрочный бан помечается явно', () => {
    const text = banMessage({ bannedUntil: null, bannedReason: null })
    expect(text).toContain('Аккаунт заблокирован')
    expect(text).toContain('(бессрочно)')
  })

  it('добавляет причину, когда она указана', () => {
    expect(banMessage({ bannedUntil: null, bannedReason: 'спам' })).toContain(': спам')
  })

  it('не оставляет пустого двоеточия без причины', () => {
    expect(banMessage({ bannedUntil: null, bannedReason: null })).not.toContain(':')
  })

  it('для срочного бана показывает дату вместо пометки о бессрочности', () => {
    const text = banMessage({ bannedUntil: minutes(60), bannedReason: null })
    expect(text).toContain(' до ')
    expect(text).not.toContain('(бессрочно)')
  })
})

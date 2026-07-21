import { describe, expect, it } from 'vitest'
import { summarizeReactions } from './reactions'

describe('свод реакций', () => {
  it('без реакций отдаёт пустой список', () => {
    expect(summarizeReactions([], 'me')).toEqual([])
  })

  it('считает несколько реакций одним эмодзи', () => {
    const rows = [
      { emoji: '👍', userId: 'a' },
      { emoji: '👍', userId: 'b' },
      { emoji: '👍', userId: 'c' },
    ]
    expect(summarizeReactions(rows, 'me')).toEqual([{ emoji: '👍', count: 3, mine: false }])
  })

  it('помечает своей ту реакцию, где есть смотрящий', () => {
    const rows = [
      { emoji: '👍', userId: 'other' },
      { emoji: '🔥', userId: 'me' },
    ]
    expect(summarizeReactions(rows, 'me')).toEqual([
      { emoji: '👍', count: 1, mine: false },
      { emoji: '🔥', count: 1, mine: true },
    ])
  })

  // Своя реакция может прийти не первой в выборке — флаг всё равно должен подняться.
  it('поднимает флаг, даже если своя реакция пришла последней', () => {
    const rows = [
      { emoji: '👍', userId: 'a' },
      { emoji: '👍', userId: 'b' },
      { emoji: '👍', userId: 'me' },
    ]
    expect(summarizeReactions(rows, 'me')).toEqual([{ emoji: '👍', count: 3, mine: true }])
  })

  // Один и тот же список читают двое: отправитель и получатель видят одинаковые
  // счётчики, но разный признак «моя».
  it('даёт разным смотрящим одинаковые счётчики и разный признак своей', () => {
    const rows = [
      { emoji: '❤️', userId: 'sender' },
      { emoji: '❤️', userId: 'recipient' },
    ]
    const forSender = summarizeReactions(rows, 'sender')
    const forRecipient = summarizeReactions(rows, 'recipient')

    expect(forSender[0].count).toBe(forRecipient[0].count)
    expect(forSender[0].mine).toBe(true)
    expect(forRecipient[0].mine).toBe(true)
    expect(summarizeReactions(rows, 'кто-то-третий')[0].mine).toBe(false)
  })

  it('сохраняет порядок первого появления эмодзи', () => {
    const rows = [
      { emoji: '🔥', userId: 'a' },
      { emoji: '👍', userId: 'b' },
      { emoji: '🔥', userId: 'c' },
    ]
    expect(summarizeReactions(rows, 'me').map((r) => r.emoji)).toEqual(['🔥', '👍'])
  })

  it('не мутирует входной список', () => {
    const rows = [{ emoji: '👍', userId: 'a' }]
    const snapshot = JSON.parse(JSON.stringify(rows))
    summarizeReactions(rows, 'me')
    expect(rows).toEqual(snapshot)
  })
})

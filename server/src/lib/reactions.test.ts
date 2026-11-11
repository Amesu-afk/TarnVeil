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
    expect(summarizeReactions(rows, 'me')).toEqual([{ emoji: '👍', count: 3, mine: false, reactors: [] }])
  })

  it('помечает своей ту реакцию, где есть смотрящий', () => {
    const rows = [
      { emoji: '👍', userId: 'other' },
      { emoji: '🔥', userId: 'me' },
    ]
    expect(summarizeReactions(rows, 'me')).toEqual([
      { emoji: '👍', count: 1, mine: false, reactors: [] },
      { emoji: '🔥', count: 1, mine: true, reactors: [] },
    ])
  })

  // Своя реакция может прийти не первой в выборке — флаг всё равно должен подняться.
  it('поднимает флаг, даже если своя реакция пришла последней', () => {
    const rows = [
      { emoji: '👍', userId: 'a' },
      { emoji: '👍', userId: 'b' },
      { emoji: '👍', userId: 'me' },
    ]
    expect(summarizeReactions(rows, 'me')).toEqual([{ emoji: '👍', count: 3, mine: true, reactors: [] }])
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

  it('отдаёт аватарки и время реакторов в порядке постановки', () => {
    const rows = [
      {
        emoji: '❤️',
        userId: 'a',
        createdAt: new Date('2026-11-11T14:10:00.000Z'),
        user: { id: 'a', username: 'vanya', displayName: 'Ваня', avatarUrl: '/uploads/a.png' }
      },
      {
        emoji: '❤️',
        userId: 'b',
        createdAt: new Date('2026-11-11T14:12:00.000Z'),
        user: { id: 'b', username: 'wife', displayName: null, avatarUrl: null }
      }
    ]
    expect(summarizeReactions(rows, 'a')).toEqual([
      {
        emoji: '❤️',
        count: 2,
        mine: true,
        reactors: [
          {
            id: 'a',
            username: 'vanya',
            displayName: 'Ваня',
            avatarUrl: '/uploads/a.png',
            createdAt: '2026-11-11T14:10:00.000Z'
          },
          {
            id: 'b',
            username: 'wife',
            displayName: null,
            avatarUrl: null,
            createdAt: '2026-11-11T14:12:00.000Z'
          }
        ]
      }
    ])
  })

  it('без данных пользователя оставляет reactors пустым — форум и старые выборки', () => {
    const summary = summarizeReactions([{ emoji: '👍', userId: 'a' }], 'me')
    expect(summary[0].reactors).toEqual([])
    expect(summary[0].count).toBe(1)
  })
})

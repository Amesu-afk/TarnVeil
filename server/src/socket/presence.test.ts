import { describe, expect, it } from 'vitest'
import { canSeePresence } from './presence'

type Viewer = Parameters<typeof canSeePresence>[0]

const person = (over: Partial<Viewer> = {}): Viewer => ({
  id: 'me',
  serverIds: [],
  friendIds: [],
  blockedIds: [],
  ...over
})

describe('видимость presence', () => {
  it('себя видно всегда', () => {
    expect(canSeePresence(person(), person())).toBe(true)
  })

  it('друг виден без общих сообществ', () => {
    expect(canSeePresence(person({ friendIds: ['friend'] }), person({ id: 'friend' }))).toBe(true)
  })

  it('общее сообщество открывает видимость без дружбы', () => {
    expect(canSeePresence(person({ serverIds: ['s1'] }), person({ id: 'stranger', serverIds: ['s1'] }))).toBe(true)
  })

  it('чужой без общих сообществ и дружбы не виден', () => {
    expect(canSeePresence(person({ serverIds: ['s1'] }), person({ id: 'stranger', serverIds: ['s2'] }))).toBe(false)
  })

  it('блокировка скрывает в любую сторону и сильнее дружбы', () => {
    expect(canSeePresence(person({ blockedIds: ['enemy'] }), person({ id: 'enemy', serverIds: ['s1'] }))).toBe(false)
    expect(canSeePresence(person({ friendIds: ['enemy'], blockedIds: ['enemy'] }), person({ id: 'enemy' }))).toBe(false)
  })
})

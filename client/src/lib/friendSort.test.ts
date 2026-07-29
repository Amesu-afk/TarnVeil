import { describe, expect, it } from 'vitest'
import type { PersonUser } from '../app/AppData'
import { sortFriendsPinnedFirst } from './friendSort'

const friend = (id: string, displayName: string): PersonUser => ({
  id,
  username: id,
  displayName,
  avatarUrl: null,
})

describe('sortFriendsPinnedFirst', () => {
  it('поднимает закреплённых друзей выше остальных и сортирует группы по имени', () => {
    const friends = [
      friend('boris', 'Борис'),
      friend('anna', 'Анна'),
      friend('vera', 'Вера'),
    ]

    const sorted = sortFriendsPinnedFirst(friends, new Set(['vera']), (item) => item.displayName || item.username)

    expect(sorted.map((item) => item.id)).toEqual(['vera', 'anna', 'boris'])
    expect(friends.map((item) => item.id)).toEqual(['boris', 'anna', 'vera'])
  })
})

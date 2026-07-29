import type { PersonUser } from '../app/AppData'

export function sortFriendsPinnedFirst(
  friends: PersonUser[],
  pinnedIds: Set<string>,
  nameOf: (friend: PersonUser) => string
): PersonUser[] {
  return [...friends].sort((a, b) => {
    const pinnedOrder = Number(pinnedIds.has(b.id)) - Number(pinnedIds.has(a.id))
    return pinnedOrder || nameOf(a).localeCompare(nameOf(b), 'ru')
  })
}

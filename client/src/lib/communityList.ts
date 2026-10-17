import type { Community } from '../app/AppData'

export type CommunityTab = 'all' | 'managed'

export function communityList(servers: Community[], favorites: Set<string>, userId: string, tab: CommunityTab, query: string) {
  const search = query.trim().toLocaleLowerCase('ru')
  const shown = servers.filter((server) =>
    (!search || server.name.toLocaleLowerCase('ru').includes(search)) &&
    (tab !== 'managed' || server.ownerId === userId),
  )
  return {
    search, shown,
    pinned: shown.filter((server) => favorites.has(server.id)),
    others: shown.filter((server) => !favorites.has(server.id)),
    counts: { all: servers.length, managed: servers.filter((server) => server.ownerId === userId).length },
  }
}

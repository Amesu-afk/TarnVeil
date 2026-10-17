export function communityHubPath(id: string, discussions = false): string {
  const query = new URLSearchParams({ community: id })
  if (discussions) query.set('section', 'discussions')
  return `/communities?${query}`
}

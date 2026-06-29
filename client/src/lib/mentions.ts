interface NamedUser {
  id: string
  username: string
  displayName?: string | null
}

export function replaceMentionsWithIds(text: string, members: NamedUser[]): string {
  let result = text
  
  // 1. Сначала заменяем роли
  const roles = [
    { label: 'владелец', id: 'owner' },
    { label: 'админ', id: 'admin' },
    { label: 'модератор', id: 'moderator' },
    { label: 'участник', id: 'member' },
    { label: 'owner', id: 'owner' },
    { label: 'admin', id: 'admin' },
    { label: 'moderator', id: 'moderator' },
    { label: 'member', id: 'member' }
  ]
  for (const r of roles) {
    const regex = new RegExp(`@${r.label}\\b`, 'g')
    result = result.replace(regex, `<@&${r.id}>`)
  }

  // 2. Затем заменяем участников
  const sorted = [...members].sort((a, b) => b.username.length - a.username.length)
  for (const m of sorted) {
    const regex = new RegExp(`@${m.username}\\b`, 'g')
    result = result.replace(regex, `<@${m.id}>`)
  }
  return result
}

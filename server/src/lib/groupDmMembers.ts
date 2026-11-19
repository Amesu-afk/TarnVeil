import { prisma } from './prisma'

// Членство в малом групповом чате читается на каждый индикатор «печатает» и на
// каждое сообщение. Участников не больше десяти, а меняются они редко, поэтому
// держим короткий кеш: индикатор печати перестаёт быть тремя запросами к БД.
// Изменения состава обязаны сбрасывать запись явно (routes/groupDms.ts), TTL —
// страховка на случай, если какой-то путь инвалидацию пропустил.
const TTL_MS = 15_000
const MAX_ENTRIES = 500

type CachedMembers = { members: string[]; expiresAt: number }
const cache = new Map<string, CachedMembers>()

export async function groupDmMemberIds(groupId: string): Promise<string[]> {
  const now = Date.now()
  const cached = cache.get(groupId)
  if (cached && cached.expiresAt > now) return cached.members
  const rows = await prisma.groupDmMember.findMany({
    where: { groupId },
    select: { userId: true }
  })
  const members = rows.map((row) => row.userId)
  cache.set(groupId, { members, expiresAt: now + TTL_MS })
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return members
}

export function invalidateGroupDmMembers(groupId: string): void {
  cache.delete(groupId)
}

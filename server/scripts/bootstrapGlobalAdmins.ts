import 'dotenv/config'
import { prisma } from '../src/lib/prisma'

type Mode = 'grant' | 'revoke'

function usage(): never {
  console.error(`Usage:
  npm run admin:bootstrap -- --id <User.id> [--id <User.id> ...] [--apply]
  npm run admin:bootstrap -- --from-legacy-admin-users [--apply]
  npm run admin:bootstrap -- --revoke --id <User.id> [--id <User.id> ...] [--apply]

Without --apply the command only prints the planned change. The legacy option reads
ADMIN_USERS once, resolves the currently existing accounts to their immutable IDs,
and must be removed from the environment after a successful migration.`)
  process.exit(1)
}

function optionValues(argv: string[], name: string): string[] {
  const values: string[] = []
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] !== name) continue
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) usage()
    values.push(value)
    index++
  }
  return values
}

async function main() {
  const argv = process.argv.slice(2)
  const apply = argv.includes('--apply')
  const legacyUsernames = argv.includes('--from-legacy-admin-users')
  const mode: Mode = argv.includes('--revoke') ? 'revoke' : 'grant'
  const ids = optionValues(argv, '--id')

  if (legacyUsernames && mode === 'revoke') {
    throw new Error('--from-legacy-admin-users can only grant roles')
  }
  if (legacyUsernames && ids.length > 0) {
    throw new Error('Use either --id or --from-legacy-admin-users, not both')
  }
  if (!legacyUsernames && ids.length === 0) usage()

  let users: { id: string; username: string; isGuest: boolean; isGlobalAdmin: boolean }[]
  if (legacyUsernames) {
    const usernames = (process.env.ADMIN_USERS ?? '')
      .split(',')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean)
    if (usernames.length === 0) throw new Error('ADMIN_USERS is empty; provide --id instead')

    const candidates = await prisma.user.findMany({
      select: { id: true, username: true, isGuest: true, isGlobalAdmin: true }
    })
    const requested = new Set(usernames)
    users = candidates.filter((user) => requested.has(user.username.toLowerCase()))
    const byLegacyUsername = new Map<string, typeof users>()
    for (const user of users) {
      const key = user.username.toLowerCase()
      byLegacyUsername.set(key, [...(byLegacyUsername.get(key) ?? []), user])
    }
    const missing = [...requested].filter((username) => !byLegacyUsername.has(username))
    if (missing.length > 0) throw new Error(`Legacy admin account(s) not found: ${missing.join(', ')}`)
    const ambiguous = [...requested].filter((username) => (byLegacyUsername.get(username)?.length ?? 0) !== 1)
    if (ambiguous.length > 0) {
      throw new Error(`Legacy admin username(s) are ambiguous by case: ${ambiguous.join(', ')}; use --id explicitly`)
    }
  } else {
    const uniqueIds = [...new Set(ids)]
    users = await prisma.user.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, username: true, isGuest: true, isGlobalAdmin: true }
    })
    const found = new Set(users.map((user) => user.id))
    const missing = uniqueIds.filter((id) => !found.has(id))
    if (missing.length > 0) throw new Error(`User id(s) not found: ${missing.join(', ')}`)
  }

  if (users.some((user) => user.isGuest)) {
    throw new Error('Guest accounts cannot hold the global administrator role')
  }

  const changing = users.filter((user) => user.isGlobalAdmin !== (mode === 'grant'))
  const summary = users.map((user) => `${user.id} (${user.username})`).join(', ')
  console.log(`${apply ? 'Applying' : 'Planned'} ${mode} for: ${summary}`)
  if (!apply) {
    console.log('Dry run only. Re-run with --apply after verifying the immutable User.id values.')
    return
  }

  if (changing.length > 0) {
    await prisma.user.updateMany({
      where: { id: { in: changing.map((user) => user.id) } },
      data: { isGlobalAdmin: mode === 'grant' }
    })
  }
  if (changing.length === 0) {
    console.log('No database change was needed.')
    return
  }
  console.log(`Updated ${changing.length} account(s). Restart the API to refresh existing Socket.IO principals.`)
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })

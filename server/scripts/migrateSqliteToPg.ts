import 'dotenv/config'
import { DatabaseSync } from 'node:sqlite'
import { prisma } from '../src/lib/prisma'

// Одноразовый перенос данных SQLite → PostgreSQL (спайк/катовер PostgreSQL).
//
//   npx tsx scripts/migrateSqliteToPg.ts [путь-к-sqlite]   (по умолчанию prisma/dev.db)
//
// Целевая база берётся из DATABASE_URL (server/.env) — та же, что у приложения.
// Схема в ней уже должна быть накатана миграциями (npx prisma migrate deploy);
// база должна быть ПУСТОЙ — скрипт откажется писать поверх данных, чтобы прогон
// дважды не наплодил конфликтов. Сбросить: npx prisma migrate reset.
//
// Конвертация значений — по типам колонок из самого SQLite (PRAGMA table_info):
// Prisma хранит DateTime как целые миллисекунды (INTEGER), Boolean как 0/1.
// Самоссылки (DirectMessage.replyToId, GroupDmMessage.replyToId, Post.parentId)
// вставляем вторым проходом — иначе FK может указать на ещё не вставленную строку.

const sqlitePath = process.argv[2] || 'prisma/dev.db'

// Порядок — по FK-зависимостям: родители раньше детей.
const TABLES: Array<{ table: string; model: string; deferred?: string }> = [
  { table: 'User', model: 'user' },
  { table: 'Server', model: 'server' },
  { table: 'Membership', model: 'membership' },
  { table: 'Category', model: 'category' },
  { table: 'Channel', model: 'channel' },
  { table: 'Message', model: 'message' },
  { table: 'Invite', model: 'invite' },
  { table: 'Friendship', model: 'friendship' },
  { table: 'DirectMessage', model: 'directMessage', deferred: 'replyToId' },
  { table: 'DirectMessageReaction', model: 'directMessageReaction' },
  { table: 'GroupDm', model: 'groupDm' },
  { table: 'GroupDmMember', model: 'groupDmMember' },
  { table: 'GroupDmMessage', model: 'groupDmMessage', deferred: 'replyToId' },
  { table: 'GroupDmMessageReaction', model: 'groupDmMessageReaction' },
  { table: 'ReadState', model: 'readState' },
  { table: 'FriendNickname', model: 'friendNickname' },
  { table: 'PushToken', model: 'pushToken' },
  { table: 'Favorite', model: 'favorite' },
  { table: 'Discussion', model: 'discussion' },
  { table: 'Post', model: 'post', deferred: 'parentId' },
  { table: 'Reaction', model: 'reaction' },
  { table: 'Event', model: 'event' },
  { table: 'EventRsvp', model: 'eventRsvp' },
  { table: 'Block', model: 'block' },
  { table: 'Report', model: 'report' },
  { table: 'AdminAction', model: 'adminAction' },
  { table: 'Punishment', model: 'punishment' },
  { table: 'Announcement', model: 'announcement' },
]

const BATCH = 500

function convertValue(value: unknown, declType: string): unknown {
  if (value === null || value === undefined) return null
  const t = declType.toUpperCase()
  if (t === 'DATETIME') return new Date(Number(value))
  if (t === 'BOOLEAN') return Number(value) === 1
  return value
}

async function main() {
  const url = process.env.DATABASE_URL || ''
  if (!url.startsWith('postgres')) {
    throw new Error(`DATABASE_URL должен указывать на PostgreSQL, сейчас: ${url || '(пусто)'}`)
  }

  const src = new DatabaseSync(sqlitePath, { readOnly: true })
  console.log(`Источник: ${sqlitePath}\nЦель:     ${url.replace(/:[^:@/]+@/, ':***@')}\n`)

  const existing = await prisma.user.count()
  if (existing > 0) {
    throw new Error(
      `Целевая база не пуста (User: ${existing}). Сбрось её (npx prisma migrate reset) и запусти снова.`
    )
  }

  const summary: Array<{ table: string; src: number; dst: number }> = []

  for (const { table, model, deferred } of TABLES) {
    const columns = src.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; type: string }>
    const declByName = new Map(columns.map((c) => [c.name, c.type]))
    const rows = src.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[]

    const data = rows.map((row) => {
      const out: Record<string, unknown> = {}
      for (const [name, value] of Object.entries(row)) {
        out[name] = convertValue(value, declByName.get(name) || '')
      }
      return out
    })

    // Первый проход — без самоссылки: цель ссылки может идти в выборке позже источника.
    const deferredValues = new Map<string, unknown>()
    if (deferred) {
      for (const row of data) {
        if (row[deferred] != null) deferredValues.set(row.id as string, row[deferred])
        delete row[deferred]
      }
    }

    const delegate = (prisma as unknown as Record<string, { createMany: (args: { data: object[] }) => Promise<unknown> }>)[model]
    for (let i = 0; i < data.length; i += BATCH) {
      await delegate.createMany({ data: data.slice(i, i + BATCH) })
    }

    if (deferred && deferredValues.size > 0) {
      const updater = (prisma as unknown as Record<string, { update: (args: object) => Promise<unknown> }>)[model]
      for (const [id, value] of deferredValues) {
        await updater.update({ where: { id }, data: { [deferred]: value } })
      }
    }

    const dst = await (prisma as unknown as Record<string, { count: () => Promise<number> }>)[model].count()
    summary.push({ table, src: rows.length, dst })
    console.log(`${table}: ${rows.length} → ${dst}${deferred ? ` (отложенных ${deferred}: ${deferredValues.size})` : ''}`)
  }

  const mismatch = summary.filter((s) => s.src !== s.dst)
  if (mismatch.length > 0) {
    console.error('\n❌ РАСХОЖДЕНИЯ:', mismatch)
    process.exitCode = 1
  } else {
    console.log(`\n✅ Все ${summary.length} таблиц перенесены, количества совпадают.`)
  }

  src.close()
  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error(e)
  await prisma.$disconnect().catch(() => {})
  process.exit(1)
})

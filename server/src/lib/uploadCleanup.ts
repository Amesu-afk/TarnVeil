import { readdir, stat, unlink } from 'fs/promises'
import { join } from 'path'
import { prisma } from './prisma'

const SWEEP_INTERVAL = 60 * 60 * 1000 // прогон раз в час
// Сутки, а не час: файл могли загрузить и прикрепить к сообщению позже, а удаление
// уже прикреплённого оставляет в переписке битое вложение.
const MIN_AGE = 24 * 60 * 60 * 1000
// 200 URL оставляют запас до лимита параметров SQL даже в запросе с двумя IN.
const BATCH_SIZE = 200

// Какие из URL реально используются вложениями сообщений/лички/форума или аватарами.
async function referencedUrls(urls: string[]): Promise<Set<string>> {
  const used = new Set<string>()
  const remember = (url: string | null) => {
    if (url) used.add(url)
  }

  const [messages, dms, groupMessages, posts, users, servers, groups] = await Promise.all([
    prisma.message.findMany({ where: { attachmentUrl: { in: urls } }, select: { attachmentUrl: true } }),
    prisma.directMessage.findMany({ where: { attachmentUrl: { in: urls } }, select: { attachmentUrl: true } }),
    prisma.groupDmMessage.findMany({ where: { attachmentUrl: { in: urls } }, select: { attachmentUrl: true } }),
    prisma.post.findMany({ where: { attachmentUrl: { in: urls } }, select: { attachmentUrl: true } }),
    prisma.user.findMany({ where: { avatarUrl: { in: urls } }, select: { avatarUrl: true } }),
    prisma.server.findMany({
      where: { OR: [{ avatarUrl: { in: urls } }, { bannerUrl: { in: urls } }] },
      select: { avatarUrl: true, bannerUrl: true }
    }),
    prisma.groupDm.findMany({ where: { avatarUrl: { in: urls } }, select: { avatarUrl: true } })
  ])

  messages.forEach((row) => remember(row.attachmentUrl))
  dms.forEach((row) => remember(row.attachmentUrl))
  groupMessages.forEach((row) => remember(row.attachmentUrl))
  posts.forEach((row) => remember(row.attachmentUrl))
  users.forEach((row) => remember(row.avatarUrl))
  servers.forEach((row) => {
    remember(row.avatarUrl)
    remember(row.bannerUrl)
  })
  groups.forEach((row) => remember(row.avatarUrl))
  return used
}

// Один проход уборки: удаляет из uploads/ файлы, на которые не ссылается ни одно
// вложение сообщения/лички и ни один аватар. Покрывает ВСЕ пути появления «сирот»:
// удаление сообщения, очистку канала, каскад при удалении сервера/канала, а также
// файлы, которые загрузили, но так и не прикрепили.
// Проверяем только URL файлов, которые реально лежат на диске, небольшими пачками:
// так уборщик не загружает в память все вложения из БД и не делает несколько запросов на каждый файл.
// Экспортируется для тестов гонки (uploadCleanup.test.ts).
export async function sweepOnce(uploadDir: string): Promise<void> {
  let files: string[]
  try {
    files = await readdir(uploadDir)
  } catch {
    return // папки ещё нет или недоступна — нечего убирать
  }
  if (files.length === 0) return

  const now = Date.now()
  const candidates: { full: string; url: string }[] = []
  for (const name of files) {
    const full = join(uploadDir, name)
    try {
      const st = await stat(full)
      if (!st.isFile()) continue
      if (now - st.mtimeMs < MIN_AGE) continue // слишком свежий — мог ещё не быть прикреплён
      candidates.push({ full, url: `/uploads/${name}` })
    } catch {
      /* файл мог исчезнуть параллельно — игнорируем */
    }
  }
  if (candidates.length === 0) return

  let removed = 0
  for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
    const batch = candidates.slice(offset, offset + BATCH_SIZE)
    const used = await referencedUrls(batch.map((file) => file.url))
    const unused = batch.filter((file) => !used.has(file.url))
    if (unused.length === 0) continue

    // Повторная проверка непосредственно перед unlink: между первым запросом и
    // удалением файл могли прикрепить к только что отправленному сообщению.
    const rechecked = await referencedUrls(unused.map((file) => file.url))
    for (const file of unused) {
      if (rechecked.has(file.url)) continue
      try {
        await unlink(file.full)
        removed++
      } catch {
        /* файл мог исчезнуть параллельно — игнорируем */
      }
    }
  }
  if (removed > 0) console.log(`🧹 uploads: удалено ${removed} неиспользуемых файлов`)
}

// Запустить периодическую уборку. Первый прогон — через минуту после старта.
export function startUploadCleanup(uploadDir: string): void {
  setTimeout(() => {
    sweepOnce(uploadDir).catch((e) => console.error('uploads cleanup:', e))
    setInterval(() => {
      void sweepOnce(uploadDir).catch((e) => console.error('uploads cleanup:', e))
    }, SWEEP_INTERVAL)
  }, 60 * 1000)
}

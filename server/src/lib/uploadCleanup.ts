import { readdir, stat, unlink } from 'fs/promises'
import { join } from 'path'
import { prisma } from './prisma'

const SWEEP_INTERVAL = 60 * 60 * 1000 // прогон раз в час
const MIN_AGE = 60 * 60 * 1000 // не трогаем файлы моложе часа (могли загрузить, но ещё не прикрепить к сообщению)

// Один проход уборки: удаляет из uploads/ файлы, на которые не ссылается ни одно
// вложение сообщения/лички и ни один аватар. Покрывает ВСЕ пути появления «сирот»:
// удаление сообщения, очистку канала, каскад при удалении сервера/канала, а также
// файлы, которые загрузили, но так и не прикрепили.
// Проверяем только URL файлов, которые реально лежат на диске, небольшими пачками:
// так уборщик не загружает в память все вложения из БД и не делает несколько запросов на каждый файл.
async function sweepOnce(uploadDir: string) {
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

  const used = new Set<string>()
  const remember = (url: string | null) => {
    if (url) used.add(url)
  }

  // 200 URL оставляют запас до лимита параметров SQLite даже в запросе с двумя IN.
  const BATCH_SIZE = 200
  for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
    const urls = candidates.slice(offset, offset + BATCH_SIZE).map((file) => file.url)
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
  }

  let removed = 0
  for (const file of candidates) {
    if (used.has(file.url)) continue
    try {
      await unlink(file.full)
      removed++
    } catch {
      /* файл мог исчезнуть параллельно — игнорируем */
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

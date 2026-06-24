import { readdir, stat, unlink } from 'fs/promises'
import { join } from 'path'
import { prisma } from './prisma'

const SWEEP_INTERVAL = 60 * 60 * 1000 // прогон раз в час
const MIN_AGE = 60 * 60 * 1000 // не трогаем файлы моложе часа (могли загрузить, но ещё не прикрепить к сообщению)

// Один проход уборки: удаляет из uploads/ файлы, на которые не ссылается ни одно
// вложение сообщения/лички и ни один аватар. Покрывает ВСЕ пути появления «сирот»:
// удаление сообщения, очистку канала, каскад при удалении сервера/канала, а также
// файлы, которые загрузили, но так и не прикрепили.
async function sweepOnce(uploadDir: string) {
  let files: string[]
  try {
    files = await readdir(uploadDir)
  } catch {
    return // папки ещё нет или недоступна — нечего убирать
  }
  if (files.length === 0) return

  // Собираем имена всех используемых файлов из БД (url хранится как /uploads/<имя>).
  const used = new Set<string>()
  const collect = (url: string | null) => {
    if (url && url.startsWith('/uploads/')) used.add(url.slice('/uploads/'.length))
  }
  const [msgs, dms, posts, users] = await Promise.all([
    prisma.message.findMany({ where: { attachmentUrl: { not: null } }, select: { attachmentUrl: true } }),
    prisma.directMessage.findMany({ where: { attachmentUrl: { not: null } }, select: { attachmentUrl: true } }),
    prisma.post.findMany({ where: { attachmentUrl: { not: null } }, select: { attachmentUrl: true } }),
    prisma.user.findMany({ where: { avatarUrl: { not: null } }, select: { avatarUrl: true } })
  ])
  msgs.forEach((m) => collect(m.attachmentUrl))
  dms.forEach((d) => collect(d.attachmentUrl))
  posts.forEach((p) => collect(p.attachmentUrl))
  users.forEach((u) => collect(u.avatarUrl))

  const now = Date.now()
  let removed = 0
  for (const name of files) {
    if (used.has(name)) continue
    const full = join(uploadDir, name)
    try {
      const st = await stat(full)
      if (!st.isFile()) continue
      if (now - st.mtimeMs < MIN_AGE) continue // слишком свежий — мог ещё не быть прикреплён
      await unlink(full)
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
    setInterval(() => sweepOnce(uploadDir).catch((e) => console.error('uploads cleanup:', e)), SWEEP_INTERVAL)
  }, 60 * 1000)
}

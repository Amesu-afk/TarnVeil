import { PrismaClient } from '@prisma/client'

// Единый экземпляр Prisma на всё приложение.
// Через него идут все запросы к базе данных.
export const prisma = new PrismaClient()

// Настройка SQLite под конкурентный доступ (только для file:-URL, PostgreSQL в PRAGMA не нуждается):
// - WAL: читатели не блокируют писателя и наоборот (по умолчанию SQLite лочит всю БД);
//   режим хранится в файле БД и переживает перезапуск.
// - busy_timeout: при занятой блокировке ждать до 5с, а не падать сразу с SQLITE_BUSY
//   (настройка per-connection, поэтому задаём при старте).
// - synchronous=NORMAL: безопасно в паре с WAL и заметно быстрее на запись.
async function configureSqlite() {
  // Все три — через queryRawUnsafe: PRAGMA при УСТАНОВКЕ может вернуть строку
  // (journal_mode и busy_timeout возвращают значение), а executeRawUnsafe строк не
  // допускает и падает с P2010 — тогда последующие PRAGMA не применяются.
  await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;')
  await prisma.$queryRawUnsafe('PRAGMA busy_timeout = 5000;')
  await prisma.$queryRawUnsafe('PRAGMA synchronous = NORMAL;')
}
if ((process.env.DATABASE_URL || '').startsWith('file:')) {
  configureSqlite().catch((e) => console.error('SQLite PRAGMA не применились:', e))
}

import { PrismaClient } from '@prisma/client'

// Единый экземпляр Prisma на всё приложение.
// Через него идут все запросы к базе данных.
export const prisma = new PrismaClient()

// Настройка SQLite под конкурентный доступ:
// - WAL: читатели не блокируют писателя и наоборот (по умолчанию SQLite лочит всю БД);
//   режим хранится в файле БД и переживает перезапуск.
// - busy_timeout: при занятой блокировке ждать до 5с, а не падать сразу с SQLITE_BUSY
//   (настройка per-connection, поэтому задаём при старте).
// - synchronous=NORMAL: безопасно в паре с WAL и заметно быстрее на запись.
async function configureSqlite() {
  await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;')
  await prisma.$executeRawUnsafe('PRAGMA busy_timeout = 5000;')
  await prisma.$executeRawUnsafe('PRAGMA synchronous = NORMAL;')
}
configureSqlite().catch((e) => console.error('SQLite PRAGMA не применились:', e))

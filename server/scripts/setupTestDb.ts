import { execSync } from 'node:child_process'

// Прогоняет уже существующие миграции на отдельную тестовую БД (server/prisma/test.db) перед
// npm test — DATABASE_URL передаём объектом в env child_process (не через "VAR=val cmd" shell-
// синтаксис), поэтому одинаково работает и из PowerShell, и из bash. Идемпотентно: если схема
// уже накатана, prisma просто ничего не делает.
execSync('npx prisma migrate deploy', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: 'file:./test.db' }
})

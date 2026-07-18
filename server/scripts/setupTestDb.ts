import { execSync } from 'node:child_process'

const testDatabaseUrl = process.env.TEST_DATABASE_URL
  ?? 'postgresql://postgres:postgres@127.0.0.1:5544/tarnveil_test'

// Прогоняет уже существующие миграции на отдельную тестовую БД (tarnveil_test в локальном
// PostgreSQL, порт 5544) перед npm test — URL должен совпадать с vitest.config.ts.
// DATABASE_URL передаём объектом в env child_process (не через "VAR=val cmd" shell-
// синтаксис), поэтому одинаково работает и из PowerShell, и из bash. Идемпотентно: если схема
// уже накатана, prisma просто ничего не делает.
execSync('npx prisma migrate deploy', {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: testDatabaseUrl }
})

import { defineConfig } from '@playwright/test'

// E2E-дым по-настоящему поднимает стек: миграции на тестовой БД, собранный
// сервер и vite-dev клиента. Локально БД — docker compose из server/
// (pnpm не нужен: test:db:up в server), в CI — сервисный postgres джоба.
// E2E_DATABASE_URL перекрывает адрес БД в обеих средах.
const e2eDatabaseUrl =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5544/tarnveil_test'

export default defineConfig({
  testDir: './e2e',
  // Регистрация в сценарии лимитирована сервером (5 попыток/5 мин с IP),
  // а сборки в webServer занимают время — таймаут с запасом, воркер один.
  timeout: 180_000,
  workers: 1,
  reporter: process.env.CI ? 'list' : 'line',
  use: {
    baseURL: 'http://127.0.0.1:5173',
  },
  webServer: [
    {
      // Собранный сервер, а не tsx watch: запись файлов в server/ при tsx watch
      // перезапускает процесс и рвёт сокеты посреди сценария.
      command:
        'cd ../server && npx prisma generate && npx prisma migrate deploy && npm run build && node dist/index.js',
      url: 'http://127.0.0.1:3001/health',
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: e2eDatabaseUrl,
        JWT_SECRET: 'e2e-jwt-secret-not-for-production',
        DM_ENC_KEY: 'test-dm-enc-key-not-for-production-use',
      },
    },
    {
      command: 'npm run dev:renderer',
      url: 'http://127.0.0.1:5173/',
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
  ],
})

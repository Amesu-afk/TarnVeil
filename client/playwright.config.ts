import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

// E2E-дым по-настоящему поднимает стек: миграции на тестовой БД, собранный
// сервер и vite-dev клиента. Локально БД — docker compose из server/
// (pnpm не нужен: test:db:up в server), в CI — сервисный postgres джоба.
// E2E_DATABASE_URL перекрывает адрес БД в обеих средах.
const e2eDatabaseUrl =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5544/tarnveil_test'

// SFU и сервер должны делить секреты TarnMedia: берём их из server/.env
// (тот же файл читает сам сервер при старте), в конфиг и логи они не печатаются.
function serverEnvValue(name: string): string {
  try {
    const text = readFileSync(resolve(process.cwd(), '../server/.env'), 'utf8')
    const line = text.split(/\r?\n/).find((l) => l.startsWith(`${name}=`))
    return line ? line.slice(name.length + 1).trim().replace(/^"|"$/g, '') : ''
  } catch {
    return ''
  }
}
// В CI server/.env нет (файл вне git) — тогда тестовые секреты из env или дефолты:
const tarnmediaJwtSecret =
  process.env.TARNMEDIA_JWT_SECRET || serverEnvValue('TARNMEDIA_JWT_SECRET') || 'e2e-tarnmedia-jwt-secret-not-for-production'
const tarnmediaControlSecret =
  process.env.TARNMEDIA_CONTROL_SECRET ||
  serverEnvValue('TARNMEDIA_CONTROL_SECRET') ||
  'e2e-tarnmedia-control-secret-not-for-production'

export default defineConfig({
  testDir: './e2e',
  // Регистрация в сценарии лимитирована сервером (5 попыток/5 мин с IP),
  // а сборки в webServer занимают время — таймаут с запасом, воркер один.
  timeout: 180_000,
  workers: 1,
  reporter: process.env.CI ? 'list' : 'line',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    // Физических медиаустройств в CI нет: фейковые микрофон/камера от Chromium.
    // Подмена getUserMedia на пустой MediaStream не годится — SFU выселяет
    // peer без аудиотрека, и звонок умирает на старте.
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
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
        TARNMEDIA_JWT_SECRET: tarnmediaJwtSecret,
        TARNMEDIA_CONTROL_SECRET: tarnmediaControlSecret,
        TARNMEDIA_CONTROL_URL: 'http://127.0.0.1:8089',
        TARNMEDIA_PUBLIC_URL: 'ws://127.0.0.1:8088/v1/ws',
      },
    },
    {
      command: 'npm run dev:renderer',
      url: 'http://127.0.0.1:5173/',
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      // SFU для звонкового сценария. Дефолтные адреса конфига TarnMedia
      // (control 127.0.0.1:8089, origins 5173) e2e-стеку подходят как есть.
      command: 'go run ./cmd/tarnmedia',
      cwd: '../tarnmedia',
      url: 'http://127.0.0.1:8089/health',
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
      env: {
        TARNMEDIA_JWT_SECRET: tarnmediaJwtSecret,
        TARNMEDIA_CONTROL_SECRET: tarnmediaControlSecret,
      },
    },
  ],
})

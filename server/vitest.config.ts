import { defineConfig } from 'vitest/config'

// Тесты гоняются на отдельной базе tarnveil_test локального PostgreSQL (порт 5544,
// см. scripts/setupTestDb.ts — он же накатывает миграции перед прогоном), не на дев-базе.
// Секреты — фиктивные тестовые значения; dmCrypto.ts/auth.ts падают в FATAL только при
// NODE_ENV=production, так что 'test' их не задевает.
export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 15000,
    // Файлы тестов — последовательно, не параллельно: база одна на все файлы, тесты
    // используют фиксированные логины (test-admin и др.) и чистят их за собой — параллельный
    // прогон файлов ловил бы гонки на этих общих записях.
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5544/tarnveil_test',
      JWT_SECRET: 'test-jwt-secret-not-for-production-use',
      DM_ENC_KEY: 'test-dm-enc-key-not-for-production-use'
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}'],
      reporter: ['text-summary', 'json-summary']
      // Порогов пока нет: сначала CI-артефакт даст базовую цифру по серверу,
      // пороги выставим следующим шагом от неё, а не на глаз.
    }
  }
})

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
      reporter: ['text-summary', 'json-summary'],
      // Пороги — от локальной базы (lines 81.0 / statements 74.8 / branches 67.8 /
      // functions 79.4) с запасом около трёх пунктов, как у клиента.
      thresholds: { lines: 78, statements: 72, branches: 65, functions: 76 }
    }
  }
})

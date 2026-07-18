import { defineConfig } from 'vitest/config'

// Тесты гоняются на отдельной базе tarnveil_test локального PostgreSQL (порт 5433,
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
      DM_ENC_KEY: 'test-dm-enc-key-not-for-production-use',
      // Фиксированный логин глобального админа для тестов /admin/* — зарегистрируй
      // пользователя с этим именем (registerUser(app, {username: 'test-admin'})),
      // и isAdmin() для него вернёт true, как в проде через ADMIN_USERS в .env.
      ADMIN_USERS: 'test-admin'
    }
  }
})

import { defineConfig } from 'vitest/config'

// Тесты гоняются на отдельной SQLite-базе (prisma/test.db), не на дев-базе — путь
// относительно server/prisma/schema.prisma (Prisma resolve'ит "file:" оттуда, не от cwd).
// Секреты — фиктивные тестовые значения; dmCrypto.ts/auth.ts падают в FATAL только при
// NODE_ENV=production, так что 'test' их не задевает.
export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 15000,
    // Файлы тестов — последовательно, не параллельно. Каждый тестовый файл в vitest получает
    // свой изолированный модульный контекст → свой собственный PrismaClient (см. lib/prisma.ts),
    // и несколько таких клиентов, пишущих в один SQLite-файл ОДНОВРЕМЕННО, ловят ту же гонку
    // "database is locked", что уже задокументирована для прода (см. deploy-vps).
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'file:./test.db',
      JWT_SECRET: 'test-jwt-secret-not-for-production-use',
      DM_ENC_KEY: 'test-dm-enc-key-not-for-production-use',
      // Фиксированный логин глобального админа для тестов /admin/* — зарегистрируй
      // пользователя с этим именем (registerUser(app, {username: 'test-admin'})),
      // и isAdmin() для него вернёт true, как в проде через ADMIN_USERS в .env.
      ADMIN_USERS: 'test-admin'
    }
  }
})

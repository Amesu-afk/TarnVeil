import 'dotenv/config'
import { defineConfig } from 'prisma/config'

// Конфиг Prisma вместо устаревшей секции package.json#prisma (её уберут в Prisma 7).
// .env больше не читается автоматически, поэтому dotenv подключаем здесь явно.
// Схема и миграции остаются на своих местах; seed переехал из package.json.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
})

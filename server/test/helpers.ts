import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { buildApp } from '../src/app'
import { prisma } from '../src/lib/prisma'

export { prisma }

export async function makeApp(): Promise<FastifyInstance> {
  return buildApp()
}

// Закрыть Fastify И отсоединить Prisma. Тестовые файлы идут строго последовательно
// (vitest.config.ts: fileParallelism:false), но каждый поднимает свой PrismaClient —
// на Windows незакрытый файловый хендл SQLite от предыдущего файла может помешать следующему.
export async function closeApp(app: FastifyInstance): Promise<void> {
  await app.close()
  await prisma.$disconnect()
}

export function uniqueUsername(prefix = 'test'): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`
}

export const TEST_PASSWORD = 'Test-password-123!'

export interface TestUser {
  id: string
  username: string
  token: string
}

// Регистрирует нового пользователя со случайным именем через настоящий /auth/register —
// каждый тестовый файл поднимает свежий Fastify-инстанс, поэтому свой собственный счётчик
// rate-limit (5 регистраций/5мин на /auth/register); держим до 4 регистраций на файл.
export async function registerUser(
  app: FastifyInstance,
  overrides: { username?: string; password?: string } = {}
): Promise<TestUser> {
  const username = overrides.username ?? uniqueUsername()
  const password = overrides.password ?? TEST_PASSWORD
  const res = await app.inject({ method: 'POST', url: '/auth/register', payload: { username, password } })
  if (res.statusCode !== 201) {
    throw new Error(`registerUser(${username}) вернул ${res.statusCode}: ${res.body}`)
  }
  const body = res.json() as { token: string; user: { id: string } }
  return { id: body.user.id, username, token: body.token }
}

export function authHeader(user: TestUser): { authorization: string } {
  return { authorization: `Bearer ${user.token}` }
}

// Токен не несёт глобальную роль: requireActiveUser всегда читает её из БД.
// Поэтому тот же JWT можно использовать сразу после служебного повышения.
export async function promoteToGlobalAdmin(user: TestUser): Promise<void> {
  await prisma.user.update({ where: { id: user.id }, data: { isGlobalAdmin: true } })
}

import type { FastifyInstance } from 'fastify'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { requireActiveUser } from '../lib/requireActiveUser'

// Момент старта процесса: вместе с коммитом отвечает на вопрос «а моя правка вообще
// доехала?» — деплой всегда перезапускает pm2, так что свежий startedAt = свежий код.
const STARTED_AT = new Date().toISOString()

// Читается один раз за жизнь процесса: оба файла меняются только деплоем, а он
// процесс перезапускает. В деве после правки package.json нужен рестарт — это ок.
let cached: { version: string; commit: string | null } | null = null

async function buildInfo(): Promise<{ version: string; commit: string | null }> {
  if (cached) return cached

  // Пользовательская версия — из client/package.json (1.8.0): именно её видно в APK,
  // в desktop-сборке и в манифестах обновлений. В server/package.json стоит 0.0.0 —
  // серверный пакет никогда не версионировался и показывать его было бы враньём.
  let version = ''
  try {
    const raw = await fsp.readFile(join(process.cwd(), '..', 'client', 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    if (typeof parsed.version === 'string') version = parsed.version
  } catch {
    /* нет файла (сборка без клиента рядом) — отдадим пустую строку, клиент покажет «—» */
  }

  // DEPLOYED_COMMIT кладёт deploy.sh рядом с приложением. Локально его нет — это норма.
  let commit: string | null = null
  try {
    const raw = (await fsp.readFile(join(process.cwd(), '..', 'DEPLOYED_COMMIT'), 'utf8')).trim()
    if (/^[0-9a-f]{7,40}$/.test(raw)) commit = raw.slice(0, 7)
  } catch {
    /* дев-запуск или ручная выкладка — коммит просто неизвестен */
  }

  cached = { version, commit }
  return cached
}

// Что за сборка отвечает на запросы. Под авторизацией: версия и коммит — не секрет,
// но и светить их анониму незачем, а пользователю они нужны только внутри приложения
// (Настройки → Обновление → «О приложении»), где он уже вошёл.
export async function versionRoutes(app: FastifyInstance) {
  app.get('/version', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const info = await buildInfo()
    return reply.send({ version: info.version, commit: info.commit, startedAt: STARTED_AT })
  })
}

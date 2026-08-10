import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'

// Две РАЗНЫЕ проверки, и разница между ними принципиальна.
//
// `/health` — «процесс жив». Отвечает, пока жив Node, ничего вокруг не трогает. На него
// опирается смоук-тест деплоя (deploy.sh ждёт "status":"ok"), поэтому форма ответа
// зафиксирована и менять её нельзя.
//
// `/health/ready` — «сервис работоспособен». Для внешнего мониторинга первого мало:
// Postgres может лежать, а Node продолжит бодро отдавать 200 — монитор останется
// зелёным, пока приложение полностью нерабочее. Здесь проверяется база, без которой
// не работает вообще ничего, и при её отказе отдаётся 503: любой монитор понимает его
// как «упало», без настройки разбора тела ответа.
//
// Почему тут НЕ проверяется свой SFU, хотя соблазн был. Без него ломаются звонки, но
// переписка, сообщества и друзья работают — это деградация, а не падение, и ронять из-за
// неё общий статус значит будить человека ложной тревогой (systemd поднимает SFU за 2 с).
// К тому же у SFU есть собственная проверка, уже открытая наружу через Caddy:
// https://tarnveil.ru/media-sfu/health. Правильно вести по монитору на компонент, а не
// смешивать разные отказы в один флаг.

const CHECK_TIMEOUT_MS = 3_000
// Эндпоинт открытый (монитор не умеет логиниться), поэтому результат ненадолго кэшируем:
// иначе кто угодно мог бы дёргать базу в цикле. Мониторы опрашивают раз в минуту-пять,
// так что на свежесть это не влияет.
const CACHE_MS = 5_000

type CheckState = 'ok' | 'fail'
interface Readiness {
  ready: boolean
  checks: { db: CheckState }
}

let cached: { at: number; value: Readiness } | null = null

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ])
}

async function checkDb(): Promise<CheckState> {
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1`, CHECK_TIMEOUT_MS)
    return 'ok'
  } catch {
    return 'fail'
  }
}

async function readiness(): Promise<Readiness> {
  const now = Date.now()
  if (cached && now - cached.at < CACHE_MS) return cached.value

  const db = await checkDb()
  const value: Readiness = { ready: db === 'ok', checks: { db } }
  cached = { at: now, value }
  return value
}

export async function healthRoutes(fastify: FastifyInstance) {
  fastify.get('/health', async () => ({ status: 'ok', service: 'tarnveil-server' }))

  fastify.get('/health/ready', async (_request, reply) => {
    const value = await readiness()
    // Наружу — только состояния проверок, без текстов ошибок: эндпоинт открыт, и
    // подсказывать, что именно у нас сломалось, незачем.
    return reply.code(value.ready ? 200 : 503).send(value)
  })
}

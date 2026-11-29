import type { FastifyInstance } from 'fastify'
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto'
import { prisma } from '../lib/prisma'
import { isAdmin, issueMediaToken, signToken } from '../lib/auth'
import { banActive, banMessage } from '../lib/ban'
import { requireActiveUser } from '../lib/requireActiveUser'
import { createSession, describeDevice, reportNewLogin } from '../lib/sessions'

// Вход по QR-коду. Схема — docs/qr-login-draft.md.
//
// Десктоп без сессии создаёт тикет и показывает QR. Телефон, где сессия уже есть,
// сканирует QR (или вводит короткий код), видит «кто просит вход» и подтверждает.
// Десктоп забирает тикет и получает обычную сессию — со своим sid, отзываемую из
// настроек, как любой другой вход.
//
// Ключ переписки едет вместе с подтверждением, но сервер его не видит: телефон
// шифрует Master Key на эфемерный ECDH-ключ десктопа (ephPub в тикете) и кладёт
// в тикет только зашифрованный конверт. Без переноса ключа новый вход читал бы
// личные сообщения как «🔒 Зашифровано» до первого входа с паролем.
//
// В базе от секрета QR — только SHA-256. Короткий код существует для ввода
// вручную и живёт те же 120 секунд.

const TTL_MS = 120_000
// Без похожих друг на друга символов: код диктуют голосом и переписывают с экрана.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

// Сравнение хешей постоянного времени: длина у hex-строк фиксированная, но
// timingSafeEqual требует одинаковых буферов — проверяем это явно.
function sameSecretHash(storedHash: string, candidate: string): boolean {
  const a = Buffer.from(storedHash, 'hex')
  const b = Buffer.from(sha256(candidate), 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

function newShortCode(): string {
  let code = ''
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return code
}

function normalizeCode(value: unknown): string {
  return typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : ''
}

// «203.0.113.*», «2001:db8:1:2::…» — телефону достаточно узнать район и сеть,
// полный адрес нового входа он не получает.
function maskIp(ip: string | null): string | null {
  if (!ip) return null
  if (ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean)
    return `${groups.slice(0, 3).join(':')}::…`
  }
  return ip.replace(/^(\d+\.\d+)\.\d+\.\d+$/, '$1.*.*')
}

function expired(ticket: { expiresAt: Date }): boolean {
  return ticket.expiresAt.getTime() <= Date.now()
}

export async function qrLoginRoutes(app: FastifyInstance) {
  // Начать вход: десктоп присылает открытый эфемерный ключ, получает пару
  // (id, secret) для QR и короткий код для ручного ввода.
  app.post(
    '/auth/qr/start',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { ephPub?: unknown }
      const ephPub = body.ephPub
      // Неопубликованный ключ P-256 в base64 — 87–88 символов; рамки с запасом.
      if (typeof ephPub !== 'string' || ephPub.length < 80 || ephPub.length > 200) {
        return reply.code(400).send({ error: 'Некорректный ключ устройства' })
      }

      // Подчищаем давно протухшие: держать их незачем, а короткий код должен
      // оставаться коротким и без коллизий.
      await prisma.qrLoginTicket
        .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 60_000) } } })
        .catch(() => {})

      let shortCode = newShortCode()
      for (let attempt = 0; attempt < 3; attempt++) {
        const taken = await prisma.qrLoginTicket.findUnique({
          where: { shortCode },
          select: { id: true }
        })
        if (!taken) break
        shortCode = newShortCode()
      }

      const secret = newSecret()
      const ticket = await prisma.qrLoginTicket.create({
        data: {
          secretHash: sha256(secret),
          shortCode,
          ephPub,
          requestingIp: request.ip || null,
          requestingUa: (request.headers['user-agent'] ?? '').slice(0, 300) || null,
          expiresAt: new Date(Date.now() + TTL_MS)
        },
        select: { id: true, expiresAt: true }
      })

      return reply.send({
        id: ticket.id,
        secret,
        shortCode,
        expiresAt: ticket.expiresAt.toISOString()
      })
    }
  )

  // Опрос состояния. Секрет — в теле, а не в URL: адреса запросов попадают в
  // журналы доступа, а секрет тикета туда попадать не должен.
  app.post(
    '/auth/qr/status',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { id?: unknown; secret?: unknown }
      const id = typeof body.id === 'string' ? body.id : ''
      const secret = typeof body.secret === 'string' ? body.secret : ''
      const ticket = id
        ? await prisma.qrLoginTicket.findUnique({ where: { id } })
        : null
      if (!ticket || !sameSecretHash(ticket.secretHash, secret)) {
        return reply.code(404).send({ error: 'Код входа не найден' })
      }
      if (expired(ticket)) return reply.code(410).send({ status: 'expired' })
      return reply.send({ status: ticket.status, expiresAt: ticket.expiresAt.toISOString() })
    }
  )

  // Что именно просят подтвердить: устройство и сеть запрашивающей стороны.
  // Доступно только вошедшему пользователю — это экран подтверждения на телефоне.
  app.post(
    '/auth/qr/lookup',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const user = await requireActiveUser(request, reply)
      if (!user) return

      const body = (request.body ?? {}) as { id?: unknown; secret?: unknown; code?: unknown }
      const id = typeof body.id === 'string' ? body.id : ''
      const secret = typeof body.secret === 'string' ? body.secret : ''
      const code = normalizeCode(body.code)

      let ticket = null
      if (id && secret) {
        ticket = await prisma.qrLoginTicket.findUnique({ where: { id } })
        if (ticket && !sameSecretHash(ticket.secretHash, secret)) ticket = null
      } else if (code) {
        ticket = await prisma.qrLoginTicket.findUnique({ where: { shortCode: code } })
      }

      if (!ticket) return reply.code(404).send({ error: 'Код входа не найден' })
      if (expired(ticket)) return reply.code(410).send({ error: 'Срок действия кода истёк' })
      if (ticket.status !== 'pending') {
        return reply.code(409).send({ error: 'Этот код входа уже подтверждён или использован' })
      }

      return reply.send({
        id: ticket.id,
        ephPub: ticket.ephPub,
        device: describeDevice(ticket.requestingUa),
        ip: maskIp(ticket.requestingIp),
        expiresAt: ticket.expiresAt.toISOString()
      })
    }
  )

  // Подтверждение с устройства, где сессия уже есть. envelope — необязательный
  // зашифрованный Master Key (см. lib/crypto/qrTransfer на клиенте): сервер
  // перекладывает его из тикета в ответ claim, не пытаясь открыть.
  app.post(
    '/auth/qr/approve',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const user = await requireActiveUser(request, reply)
      if (!user) return

      const body = (request.body ?? {}) as {
        id?: unknown
        secret?: unknown
        code?: unknown
        envelope?: unknown
      }
      const id = typeof body.id === 'string' ? body.id : ''
      const secret = typeof body.secret === 'string' ? body.secret : ''
      const code = normalizeCode(body.code)
      const envelope = typeof body.envelope === 'string' ? body.envelope : null
      if (envelope && envelope.length > 4096) {
        return reply.code(400).send({ error: 'Слишком большой пакет ключей' })
      }

      let ticket = null
      if (id && secret) {
        ticket = await prisma.qrLoginTicket.findUnique({ where: { id } })
        if (ticket && !sameSecretHash(ticket.secretHash, secret)) ticket = null
      } else if (code) {
        ticket = await prisma.qrLoginTicket.findUnique({ where: { shortCode: code } })
      }

      if (!ticket) return reply.code(404).send({ error: 'Код входа не найден' })
      if (expired(ticket)) return reply.code(410).send({ error: 'Срок действия кода истёк' })

      // Атомарно: два одновременных подтверждения не должны перезаписать тикет.
      const approved = await prisma.qrLoginTicket.updateMany({
        where: { id: ticket.id, status: 'pending' },
        data: {
          status: 'approved',
          userId: user.userId,
          envelope,
          approvedAt: new Date()
        }
      })
      if (approved.count === 0) {
        return reply.code(409).send({ error: 'Этот код входа уже подтверждён или использован' })
      }
      return reply.send({ ok: true })
    }
  )

  // Обмен подтверждённого тикета на сессию. Секрет нужен, чтобы забрать вход
  // могла только та сторона, которая нарисовала QR; тикет одноразовый.
  app.post(
    '/auth/qr/claim',
    { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { id?: unknown; secret?: unknown }
      const id = typeof body.id === 'string' ? body.id : ''
      const secret = typeof body.secret === 'string' ? body.secret : ''

      const ticket = id ? await prisma.qrLoginTicket.findUnique({ where: { id } }) : null
      if (!ticket || !sameSecretHash(ticket.secretHash, secret)) {
        return reply.code(404).send({ error: 'Код входа не найден' })
      }
      if (expired(ticket)) return reply.code(410).send({ error: 'Срок действия кода истёк' })
      if (ticket.status !== 'approved' || !ticket.userId) {
        return reply.code(409).send({ error: 'Вход ещё не подтверждён' })
      }

      const user = await prisma.user.findUnique({
        where: { id: ticket.userId },
        select: {
          id: true,
          username: true,
          displayName: true,
          avatarUrl: true,
          isGuest: true,
          isGlobalAdmin: true,
          mustChangePassword: true,
          sessionVersion: true,
          bannedAt: true,
          bannedUntil: true,
          bannedReason: true
        }
      })
      if (!user) return reply.code(409).send({ error: 'Аккаунт больше не доступен' })
      // Пока код висел на экране, аккаунт могли забанить: вход не выдаём.
      if (banActive(user)) return reply.code(403).send({ error: banMessage(user), code: 'banned' })

      const claimed = await prisma.qrLoginTicket.updateMany({
        where: { id: ticket.id, status: 'approved' },
        data: { status: 'claimed', claimedAt: new Date() }
      })
      if (claimed.count === 0) {
        return reply.code(409).send({ error: 'Код входа уже использован' })
      }

      const sid = await createSession(request, user.id)
      // Тот же след и то же оповещение, что при входе паролем: QR-вход — это
      // полноценный новый вход с нового устройства.
      void reportNewLogin(request, user.id, sid)
      const token = signToken({
        userId: user.id,
        username: user.username,
        sessionVersion: user.sessionVersion,
        sid
      })

      return reply.send({
        token,
        mediaToken: user.mustChangePassword ? null : issueMediaToken(user.id, user.sessionVersion, sid),
        envelope: ticket.envelope,
        user: {
          id: user.id,
          username: user.username,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          isGuest: user.isGuest,
          mustChangePassword: user.mustChangePassword,
          isAdmin: isAdmin(user)
        }
      })
    }
  )
}

// Протухшие тикеты не нужны никому: claim по ним уже невозможен. Метёт раз в
// полчаса, с запасом в 10 минут — на случай расхождения часов у клиента.
export function startQrTicketSweep(): void {
  const sweep = setInterval(
    () => {
      prisma.qrLoginTicket
        .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 10 * 60 * 1000) } } })
        .catch(() => {})
    },
    30 * 60 * 1000
  )
  sweep.unref()
}

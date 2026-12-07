import type { FastifyInstance } from 'fastify'
import os from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { prisma } from '../lib/prisma'
import { hashPassword, isAdmin, passwordError } from '../lib/auth'
import { logAdminAction } from '../lib/audit'
import { hasEncryptedHistory } from '../lib/keyRotation'
import { disconnectUser, emitToUser, getPresenceStats } from '../lib/realtime'
import { requireActiveUser } from '../lib/requireActiveUser'
import { revokeTarnMediaUser } from '../lib/tarnmediaAdmin'
import { DELETED_USER_ID, deleteAccountPreservingSharedContent } from '../lib/accountDeletion'
import { UPLOAD_DIR } from './upload'

// Дата «по Москве» (UTC+3, переходов на летнее время нет с 2014): пользователи в РФ,
// а сервер живёт в UTC — без сдвига события 00:00–03:00 МСК падали бы в предыдущий день.
const MSK_OFFSET_MS = 3 * 3600000
function dayKeyMsk(d: Date | number): string {
  return new Date(+d + MSK_OFFSET_MS).toISOString().slice(0, 10)
}

// Суммарные тики CPU по всем ядрам — процент загрузки считаем по дельте двух замеров.
function cpuTimes(): { idle: number; total: number } {
  let idle = 0
  let total = 0
  for (const cpu of os.cpus()) {
    for (const [kind, ticks] of Object.entries(cpu.times)) {
      total += ticks
      if (kind === 'idle') idle += ticks
    }
  }
  return { idle, total }
}

// «Доступная» память: читаем MemAvailable из /proc/meminfo — это то же число, что
// показывает `free` в колонке available (с ним used = total - available сходится с free).
// os.freemem() в нынешнем libuv возвращает ровно его же, но раньше отдавал MemFree
// (без реклейма кэшей, в разы меньше), поэтому не полагаемся на версию рантайма
// и оставляем его только фоллбеком для не-Linux.
async function memAvailableBytes(): Promise<number> {
  try {
    const txt = await fsp.readFile('/proc/meminfo', 'utf8')
    const m = txt.match(/^MemAvailable:\s+(\d+) kB$/m)
    if (m) return Number(m[1]) * 1024
  } catch {
    /* не Linux — ниже фоллбек */
  }
  return os.freemem()
}

// Размер БД: PostgreSQL — pg_database_size текущей базы; SQLite — размер файла
// (file:./dev.db разрешается от server/prisma, так его понимает Prisma —
// относительно schema.prisma). Иное — вернём null.
async function dbSizeBytes(): Promise<number | null> {
  const url = process.env.DATABASE_URL || 'file:./dev.db'
  if (url.startsWith('postgres')) {
    try {
      const rows = await prisma.$queryRaw<{ size: bigint }[]>`SELECT pg_database_size(current_database()) AS size`
      return rows.length ? Number(rows[0].size) : null
    } catch {
      return null
    }
  }
  if (!url.startsWith('file:')) return null
  let p = url.slice('file:'.length).split('?')[0]
  if (!isAbsolute(p)) p = join(process.cwd(), 'prisma', p)
  try {
    return (await fsp.stat(p)).size
  } catch {
    return null
  }
}

// Занято вложениями: uploads/ — плоская папка, скан дешёвый (админ-эндпоинт).
async function uploadsUsage(): Promise<{ bytes: number; files: number } | null> {
  try {
    const names = await fsp.readdir(UPLOAD_DIR)
    let bytes = 0
    let files = 0
    for (const name of names) {
      try {
        const st = await fsp.stat(join(UPLOAD_DIR, name))
        if (st.isFile()) {
          bytes += st.size
          files++
        }
      } catch {
        /* файл могли удалить между readdir и stat */
      }
    }
    return { bytes, files }
  } catch {
    return null
  }
}

// Свежесть бэкапов. Смотрим на сами файлы в $APP/backups (cron кладёт их в 4:00 МСК),
// а не на backup.log: лог пишется последней строкой и может остаться от прошлого удачного
// прогона, тогда как сегодняшний дамп не создался (кончилось место, упал pg_dump).
// Файлов десятки — readdir+stat дешевле, чем кажется, и роут всё равно админский.
const BACKUP_DIR = join(process.cwd(), '..', 'backups')

interface BackupEntry {
  at: string
  bytes: number
}

export async function backupsStatus(dir: string = BACKUP_DIR): Promise<{
  db: BackupEntry | null
  files: BackupEntry | null
  count: number
  totalBytes: number
} | null> {
  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch {
    return null // папки нет (дев-машина) — карточку просто не показываем
  }
  let db: BackupEntry | null = null
  let files: BackupEntry | null = null
  let count = 0
  let totalBytes = 0
  for (const name of names) {
    const isDb = name.startsWith('db.dump.')
    const isFiles = name.startsWith('files.') && name.endsWith('.tar.gz')
    if (!isDb && !isFiles) continue
    try {
      const st = await fsp.stat(join(dir, name))
      if (!st.isFile()) continue
      count++
      totalBytes += st.size
      // Имена содержат метку времени, но ориентируемся на mtime: он не врёт даже
      // если файл дописывался или его перенесли.
      const entry: BackupEntry = { at: st.mtime.toISOString(), bytes: st.size }
      if (isDb) {
        if (!db || entry.at > db.at) db = entry
      } else if (!files || entry.at > files.at) {
        files = entry
      }
    } catch {
      /* файл могли удалить между readdir и stat (ротация) */
    }
  }
  return { db, files, count, totalBytes }
}

// Загрузка CPU без искусственной паузы в каждом запросе: держим последний снимок
// тиков и считаем дельту к нему. Дашборд опрашивается часто, поэтому окном становится
// сам интервал опроса, а ответ уходит мгновенно. Если снимка нет или он протух
// (никто не смотрел дашборд минуту) — берём короткую пробу в 250 мс, как раньше.
const CPU_MARK_MIN_MS = 500
const CPU_MARK_MAX_MS = 60_000
let cpuMark: { at: number; times: { idle: number; total: number } } | null = null

async function cpuPercentNow(): Promise<number> {
  const age = cpuMark ? Date.now() - cpuMark.at : Infinity
  let t0 = cpuMark && age >= CPU_MARK_MIN_MS && age <= CPU_MARK_MAX_MS ? cpuMark.times : null
  if (!t0) {
    t0 = cpuTimes()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  const t1 = cpuTimes()
  cpuMark = { at: Date.now(), times: t1 }
  const dTotal = t1.total - t0.total
  const dIdle = t1.idle - t0.idle
  if (dTotal <= 0) return 0
  return Math.min(100, Math.max(0, (1 - dIdle / dTotal) * 100))
}

// Дисковая часть показателей: размер БД, скан uploads/, statfs, свежесть бэкапов.
// Меняется она медленно, а стоит обхода каталогов — при частом опросе это единственное,
// что реально грузит машину. Держим её в кеше на 30 с (CPU, память и онлайн при этом
// остаются живыми на каждом запросе); параллельные запросы делят один сбор.
const SLOW_TTL_MS = 30_000

interface SlowStats {
  dbBytes: number | null
  uploads: { bytes: number; files: number } | null
  disk: { total: number; free: number; used: number } | null
  backups: Awaited<ReturnType<typeof backupsStatus>>
}

let slowCache: { at: number; value: SlowStats } | null = null
let slowInflight: Promise<SlowStats> | null = null

function collectSlowStats(): Promise<SlowStats> {
  return Promise.all([
    dbSizeBytes(),
    uploadsUsage(),
    fsp
      .statfs(process.cwd())
      .then((st) => ({
        total: st.bsize * st.blocks,
        free: st.bsize * st.bavail,
        used: st.bsize * (st.blocks - st.bfree)
      }))
      .catch(() => null),
    backupsStatus()
  ]).then(([dbBytes, uploads, disk, backups]) => ({ dbBytes, uploads, disk, backups }))
}

async function slowStats(): Promise<SlowStats> {
  if (slowCache && Date.now() - slowCache.at < SLOW_TTL_MS) return slowCache.value
  if (!slowInflight) {
    slowInflight = collectSlowStats()
      .then((value) => {
        slowCache = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        slowInflight = null
      })
  }
  return slowInflight
}

// Роуты модерации — доступны только глобальному администратору из БД.
// Сравнение ключа восстановления без утечки по времени: сравнение через !==
// измерялось бы по байтам в сетевом обмене, а токен — часть пути «подменить
// encPrivKey»; остальные подписи (media/upload) в проекте сравнены timingSafeEqual.
function keyRestoreTokenMatches(actual: string | null, expected: string | undefined): boolean {
  if (!actual || !expected) return false
  const a = Buffer.from(actual, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function adminRoutes(app: FastifyInstance) {
  // Список всех пользователей со статистикой и статусом бана — основа админ-панели.
  app.get('/admin/users', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const query = request.query as { limit?: string; offset?: string; search?: string; keyless?: string }
    const parsedLimit = Number(query.limit)
    const limit = Number.isFinite(parsedLimit) ? Math.min(200, Math.max(1, Math.floor(parsedLimit))) : 100
    const parsedOffset = Number(query.offset)
    const offset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? Math.floor(parsedOffset) : 0
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : ''
    const keyless = query.keyless === '1' || query.keyless === 'true'
    const where = {
      // Tombstone-аккаунт, на который перепривязан контент удалённых пользователей,
      // не показываем в админке (и не считаем в total/keyless).
      id: { not: DELETED_USER_ID },
      ...(search
        ? {
            OR: [
              { username: { contains: search, mode: 'insensitive' as const } },
              { displayName: { contains: search, mode: 'insensitive' as const } }
            ]
          }
        : {}),
      ...(keyless
        ? { isGlobalAdmin: false, escrowEncPrivKey: null, recoveryEncPrivKey: null }
        : {})
    }
    const now = new Date()
    const [users, total, keylessCount, bannedCount] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: offset,
        take: limit,
        select: {
          id: true,
          username: true,
          displayName: true,
          avatarUrl: true,
          isGuest: true,
          isGlobalAdmin: true,
          mustChangePassword: true,
          createdAt: true,
          lastSeenAt: true,
          bannedAt: true,
          bannedUntil: true,
          bannedReason: true,
          // Только признаки, не ключевой материал: администратору надо ЗАРАНЕЕ видеть,
          // чем кончится сброс пароля, а не узнавать об отсутствии копии постфактум.
          escrowEncPrivKey: true,
          recoveryEncPrivKey: true,
          _count: { select: { messages: true, ownedServers: true, memberships: true } }
        }
      }),
      prisma.user.count({ where }),
      prisma.user.count({
        where: { id: { not: DELETED_USER_ID }, isGlobalAdmin: false, escrowEncPrivKey: null, recoveryEncPrivKey: null }
      }),
      prisma.user.count({
        where: { bannedAt: { not: null }, OR: [{ bannedUntil: null }, { bannedUntil: { gt: now } }] }
      })
    ])
    // Флаг админа считается на сервере по БД — клиенту, чтобы прятать опасные действия.
    return reply.send({
      users: users.map(({ isGlobalAdmin, escrowEncPrivKey, recoveryEncPrivKey, ...publicUser }) => ({
        ...publicUser,
        isAdmin: isAdmin({ isGlobalAdmin }),
        hasEscrowBackup: !!escrowEncPrivKey,
        hasRecoveryCode: !!recoveryEncPrivKey
      })),
      total,
      nextOffset: offset + users.length < total ? offset + users.length : null,
      keylessCount,
      bannedCount
    })
  })

  // Восстановление доступа: глобальный администратор сам задаёт временный пароль,
  // который можно передать пользователю. Пароль никогда не возвращается и не попадает
  // в аудит. Старые сессии отзываются, а следующий вход разрешает только обязательную
  // установку собственного пароля. E2EE-пару не удаляем: на прежнем устройстве клиент
  // сможет взять локальный приватный ключ и перешифровать его новым паролем, сохранив
  // доступ к уже существующей личной переписке.
  app.post(
    '/admin/users/:userId/reset-password',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const admin = await requireActiveUser(request, reply)
      if (!admin) return
      if (!isAdmin(admin)) return reply.code(403).send({ error: 'Только для администратора' })

      const { userId } = request.params as { userId: string }
      const { temporaryPassword, confirmHistoryLoss } = (request.body ?? {}) as {
        temporaryPassword?: string
        confirmHistoryLoss?: boolean
      }
      if (userId === admin.userId) {
        return reply.code(400).send({ error: 'Свой пароль измените в настройках аккаунта' })
      }
      if (!temporaryPassword) return reply.code(400).send({ error: 'Укажите временный пароль' })
      const validationError = passwordError(temporaryPassword)
      if (validationError) return reply.code(400).send({ error: validationError })

      const target = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          username: true,
          isGlobalAdmin: true,
          escrowEncPrivKey: true,
          recoveryEncPrivKey: true,
          adminRecoveryEncPrivKey: true
        }
      })
      if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
      if (isAdmin(target)) {
        return reply.code(400).send({ error: 'Нельзя сбросить пароль другого глобального администратора' })
      }

      // Сброс пароля человеку, у которого нет НИ ОДНОЙ копии ключа, — почти гарантированная
      // потеря переписки: войти он сможет только по временному паролю, а тот прежний ключ не
      // открывает, и на новом устройстве клиенту останется лишь создать новую пару.
      //
      // Правильное действие тут — не сбрасывать, а попросить человека просто зайти в
      // приложение: копия ключа создастся сама при первом же входе, и после этого сброс
      // становится безопасным. Поэтому отказываем по умолчанию, а не предупреждаем: 2026-07-29
      // предупреждение в интерфейсе уже было и не спасло.
      const noBackup =
        !target.escrowEncPrivKey && !target.recoveryEncPrivKey && !target.adminRecoveryEncPrivKey
      if (noBackup && !confirmHistoryLoss && (await hasEncryptedHistory(userId))) {
        return reply.code(400).send({
          error:
            'У этого пользователя нет ни копии ключа, ни кода восстановления. Сброс сейчас лишит его всей личной переписки. Попросите его сначала войти в приложение — копия ключа создастся сама.',
          code: 'no_key_backup'
        })
      }

      // Пропуск на возврат ключа именно для ЭТОГО сброса. Без него два сброса подряд
      // разъезжались: /restore-key от первого перешифровывал ключ под первый временный
      // пароль, тогда как живым был уже второй, и человек оставался без истории.
      const keyRestoreToken = randomBytes(32).toString('base64url')

      const [updated] = await prisma.$transaction([
        prisma.user.update({
          where: { id: userId },
          data: {
            passwordHash: await hashPassword(temporaryPassword),
            mustChangePassword: true,
            sessionVersion: { increment: 1 },
            keyRestoreToken
          },
          select: { id: true, sessionVersion: true }
        }),
        prisma.session.deleteMany({ where: { userId } })
      ])

      // Сначала даём живому клиенту мгновенно показать экран входа, затем рвём все
      // подключения. Даже если событие не успело дойти, disconnect вызовет /auth/me,
      // где отозванный sessionVersion вернёт 401 без ручного обновления страницы.
      emitToUser(userId, 'account_password_reset', {})
      disconnectUser(userId)

      let mediaRevocationPending = false
      try {
        await revokeTarnMediaUser(userId, updated.sessionVersion)
      } catch (error) {
        mediaRevocationPending = true
        request.log.error({ error, userId }, 'failed to revoke TarnMedia sessions after admin password reset')
      }

      const audit = await logAdminAction(
        admin,
        'reset_password',
        'user',
        userId,
        'Установлен временный пароль; обязательная смена при следующем входе',
        target.username
      )
      return reply.send({
        ok: true,
        mustChangePassword: true,
        mediaRevocationPending,
        audit,
        // Копия приватного ключа, запечатанная на ключ восстановления администратора.
        // Сервер её открыть не может — закрытая половина живёт офлайн. Отдаём сюда,
        // чтобы браузер администратора расшифровал её у себя, перешифровал выданным
        // временным паролем и вернул через /restore-key: тогда пользователь откроет
        // прежнюю переписку с любого устройства, ничего не помня.
        escrowEncPrivKey: target.escrowEncPrivKey,
        keyRestoreToken
      })
    }
  )

  // Эскроу-копия ключа отдельно от сброса пароля — исходник для выдачи кода
  // восстановления (см. issue-recovery ниже). Отдаём только шифротекст: открыть его
  // может лишь браузер администратора, у которого есть закрытая половина офлайн-ключа.
  app.get('/admin/users/:userId/key-backup', async (request, reply) => {
    const admin = await requireActiveUser(request, reply)
    if (!admin) return
    if (!isAdmin(admin)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    const target = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        isGlobalAdmin: true,
        pubKey: true,
        escrowEncPrivKey: true,
        recoveryEncPrivKey: true,
        adminRecoveryCodeSealed: true,
        adminRecoveryIssuedAt: true
      }
    })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (isAdmin(target)) {
      return reply.code(400).send({ error: 'Ключ другого глобального администратора недоступен' })
    }
    // Отставные пары с эскроу-копией — это переписка, зашифрованная ДО смены ключа.
    // Без них восстановление обрывалось бы на последней ротации, хотя ключи лежат целыми.
    const retired = await prisma.retiredKey.findMany({
      where: { userId, escrowEncPrivKey: { not: null } },
      orderBy: { retiredAt: 'desc' },
      select: {
        id: true,
        escrowEncPrivKey: true,
        retiredAt: true,
        adminRecoveryEncPrivKey: true,
        adminRecoveryCodeSealed: true
      }
    })
    return reply.send({
      escrowEncPrivKey: target.escrowEncPrivKey,
      hasKeyPair: !!target.pubKey,
      hasOwnRecoveryCode: !!target.recoveryEncPrivKey,
      adminRecoveryIssuedAt: target.adminRecoveryIssuedAt,
      // Заранее выпущенный код: браузер администратора распечатает его своим ключом
      // и покажет готовым, без шага «выдать». Сервер открытого кода не видел.
      adminRecoveryCodeSealed: target.adminRecoveryCodeSealed,
      retired: retired.map((entry) => ({
        id: entry.id,
        escrowEncPrivKey: entry.escrowEncPrivKey as string,
        retiredAt: entry.retiredAt,
        alreadyIssued: !!entry.adminRecoveryEncPrivKey,
        adminRecoveryCodeSealed: entry.adminRecoveryCodeSealed
      }))
    })
  })

  // Выдать пользователю одноразовый код восстановления, распечатав эскроу-копию.
  // Расшифровка и перешифровка идут в браузере администратора — сюда приходит готовая
  // обёртка. В ОТДЕЛЬНОЕ поле, а не в recoveryEncPrivKey: собственный код пользователя
  // (если он его завёл и не потерял) обязан продолжить работать.
  //
  // В отличие от restore-key это действие не привязано к сбросу пароля и не
  // перезаписывает encPrivKey: подсунуть чужой ключ им нельзя, потому что обёртку
  // всё равно открывает только сам пользователь введённым кодом, а recoverWithCode
  // на клиенте сверяет полученный приватный ключ с открытым ключом аккаунта.
  app.post(
    '/admin/users/:userId/issue-recovery',
    { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const admin = await requireActiveUser(request, reply)
      if (!admin) return
      if (!isAdmin(admin)) return reply.code(403).send({ error: 'Только для администратора' })

      const { userId } = request.params as { userId: string }
      // retiredKeyId — код для АРХИВНОЙ пары: открывает переписку, зашифрованную до
      // очередной смены ключа. Без него код выдаётся для текущей пары.
      const { recoveryEncPrivKey, retiredKeyId, adminRecoveryCodeSealed, recoveryVerifier } =
        (request.body ?? {}) as {
          recoveryEncPrivKey?: string
          retiredKeyId?: string
          adminRecoveryCodeSealed?: string
          recoveryVerifier?: string
        }
      const looksSealed = (v: unknown): v is string =>
        typeof v === 'string' && !!v && v.length <= 4000 && /^[A-Za-z0-9+/=]+$/.test(v)
      if (!looksSealed(recoveryEncPrivKey)) {
        return reply.code(400).send({ error: 'Некорректный ключ' })
      }
      // Запечатанная копия выданного кода обязана приезжать вместе с обёрткой под ним.
      // Разойдясь, эта пара заставляет администратора выдать человеку код, который уже
      // ничего не открывает: в админке показывается ПРЕЖНИЙ запечатанный код, а обёртка
      // на аккаунте закрыта новым.
      if (!looksSealed(adminRecoveryCodeSealed)) {
        return reply.code(400).send({ error: 'Некорректная запечатанная копия кода' })
      }

      const target = await prisma.user.findUnique({
        where: { id: userId },
        select: { username: true, isGlobalAdmin: true, pubKey: true }
      })
      if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
      if (isAdmin(target)) {
        return reply.code(400).send({ error: 'Нельзя выдавать код другому глобальному администратору' })
      }

      if (retiredKeyId) {
        // Проверяем принадлежность: идентификатор пришёл из браузера, и чужая архивная
        // пара по нему открываться не должна.
        const retired = await prisma.retiredKey.findFirst({
          where: { id: retiredKeyId, userId },
          select: { id: true }
        })
        if (!retired) return reply.code(404).send({ error: 'Архивная пара не найдена' })
        await prisma.retiredKey.update({
          where: { id: retired.id },
          data: { adminRecoveryEncPrivKey: recoveryEncPrivKey, adminRecoveryCodeSealed }
        })
      } else {
        if (!target.pubKey) return reply.code(400).send({ error: 'У пользователя нет пары ключей' })
        await prisma.user.update({
          where: { id: userId },
          data: {
            adminRecoveryEncPrivKey: recoveryEncPrivKey,
            adminRecoveryCodeSealed,
            adminRecoveryIssuedAt: new Date(),
            // Отпечаток выданного кода — чтобы человек мог войти им через «Забыли пароль?»,
            // а не только расшифровать переписку уже изнутри аккаунта. Прежний отпечаток
            // снимаем и когда нового не прислали (админка старой версии): иначе он пускал
            // бы в аккаунт кодом, обёртка под который только что переписана.
            adminRecoveryCodeHash:
              typeof recoveryVerifier === 'string' && recoveryVerifier
                ? await hashPassword(recoveryVerifier)
                : null
          }
        })
      }

      const audit = await logAdminAction(
        admin,
        'issue_recovery',
        'user',
        userId,
        retiredKeyId
          ? 'Выдан код восстановления для архивной пары ключей'
          : 'Выдан код восстановления переписки из резервной копии',
        target.username
      )
      return reply.send({ ok: true, audit })
    }
  )

  // Вернуть пользователю доступ к прежней переписке после сброса: администратор
  // расшифровал эскроу-копию у себя и перешифровал её временным паролем.
  // Сервер по-прежнему не видит ни закрытой половины эскроу-ключа, ни открытого
  // приватного ключа — принимает готовый шифротекст и кладёт его в encPrivKey.
  // Открытый ключ НЕ трогаем: пара та же, собеседникам ничего не меняется.
  app.post(
    '/admin/users/:userId/restore-key',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } },
    async (request, reply) => {
      const admin = await requireActiveUser(request, reply)
      if (!admin) return
      if (!isAdmin(admin)) return reply.code(403).send({ error: 'Только для администратора' })

      const { userId } = request.params as { userId: string }
      const { encPrivKey, keyRestoreToken } = (request.body ?? {}) as {
        encPrivKey?: string
        keyRestoreToken?: string
      }
      if (typeof encPrivKey !== 'string' || !encPrivKey || encPrivKey.length > 4000 || !/^[A-Za-z0-9+/=]+$/.test(encPrivKey)) {
        return reply.code(400).send({ error: 'Некорректный ключ' })
      }

      const target = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          username: true,
          isGlobalAdmin: true,
          pubKey: true,
          mustChangePassword: true,
          keyRestoreToken: true
        }
      })
      if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
      if (isAdmin(target)) {
        return reply.code(400).send({ error: 'Нельзя восстанавливать ключ другого глобального администратора' })
      }
      if (!target.pubKey) return reply.code(400).send({ error: 'У пользователя нет пары ключей' })
      // Только сразу после сброса: вне этого окна перезапись чужого encPrivKey
      // была бы способом тихо подсунуть пользователю чужой ключ.
      if (!target.mustChangePassword) {
        return reply.code(400).send({ error: 'Восстановление ключа доступно только сразу после сброса пароля' })
      }
      // И только для ТОГО сброса, которым выдан временный пароль. Иначе второй сброс,
      // случившийся между выдачей пароля и возвратом ключа, оставил бы ключ закрытым
      // паролем, который уже никому не подходит.
      if (!keyRestoreTokenMatches(target.keyRestoreToken, keyRestoreToken)) {
        return reply.code(409).send({
          error: 'Пароль этого пользователя сбрасывали заново — начните восстановление сначала.',
          code: 'stale_key_restore'
        })
      }

      // Токен одноразовый: повторный возврат ключа по нему ничего не даст.
      await prisma.user.update({ where: { id: userId }, data: { encPrivKey, keyRestoreToken: null } })
      const audit = await logAdminAction(
        admin,
        'restore_key',
        'user',
        userId,
        'Ключ переписки восстановлен из резервной копии администратора',
        target.username
      )
      return reply.send({ ok: true, audit })
    }
  )

  // Забанить пользователя (обратимо). days: число дней или null/0 = бессрочно. Кикаем его сокеты.
  app.post('/admin/users/:userId/ban', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    const body = (request.body ?? {}) as { reason?: string; days?: number | null }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя забанить самого себя' })

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true, isGlobalAdmin: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (isAdmin(target))
      return reply.code(400).send({ error: 'Нельзя забанить другого администратора' })

    // Раньше 1e308 превращался в Invalid Date и ронял запрос в 500. Принимаем только
    // целые дни в разумном диапазоне; null/0 — бессрочный бан.
    const requestedDays = body.days ?? null
    if (requestedDays !== null && (typeof requestedDays !== 'number'
      || !Number.isSafeInteger(requestedDays) || requestedDays < 0 || requestedDays > 36500)) {
      return reply.code(400).send({ error: 'Некорректный срок бана' })
    }
    const days = requestedDays && requestedDays > 0 ? requestedDays : null
    const reason = (body.reason ?? '').trim().slice(0, 500) || null
    const bannedUntil = days ? new Date(Date.now() + days * 86400000) : null

    const updated = await prisma.user.update({
      where: { id: userId },
      data: { bannedAt: new Date(), bannedUntil, bannedReason: reason, sessionVersion: { increment: 1 } }
    })
    disconnectUser(userId) // revoke Socket.IO even if the SFU control plane is unavailable
    // sessionVersion stops fresh SFU joins via the API validation endpoint;
    // this call removes an already connected peer in every room immediately.
    let mediaRevocationError: unknown
    try {
      await revokeTarnMediaUser(userId, updated.sessionVersion)
    } catch (error) {
      mediaRevocationError = error
      request.log.error({ error, userId }, 'failed to revoke TarnMedia sessions after ban')
    }
    await logAdminAction(
      user,
      'ban',
      'user',
      userId,
      `${days ? days + ' дн.' : 'бессрочно'}${reason ? ' · ' + reason : ''}`,
      target.username
    )
    if (mediaRevocationError) {
      return reply.code(503).send({ error: 'Бан применён, но активные звонки пока не удалось завершить. Проверьте TarnMedia и повторите действие.', code: 'media_revocation_pending' })
    }
    return reply.send({ ok: true, bannedUntil })
  })

  // Снять бан
  app.post('/admin/users/:userId/unban', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true, isGlobalAdmin: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })

    await prisma.user.update({
      where: { id: userId },
      data: { bannedAt: null, bannedUntil: null, bannedReason: null }
    })
    await logAdminAction(user, 'unban', 'user', userId, '', target.username)
    return reply.send({ ok: true })
  })

  // Сводная статистика платформы для дашборда: тоталы, активность, график регистраций, топы.
  app.get('/admin/stats', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const now = Date.now()
    const DAY = 86400000
    const since24 = new Date(now - DAY)
    const since7 = new Date(now - 7 * DAY)
    const since30 = new Date(now - 30 * DAY)

    const since14 = new Date(now - 14 * DAY)

    // Дешёвые счётчики — параллельно.
    const [
      users,
      servers,
      channels,
      messages,
      dms,
      discussions,
      posts,
      events,
      usersNew7,
      usersNew30,
      messages7,
      reportsOpen,
      bannedActive,
      activeDay,
      activeWeek,
      recentUsers
    ] = await Promise.all([
      prisma.user.count(),
      prisma.server.count(),
      prisma.channel.count(),
      prisma.message.count(),
      prisma.directMessage.count(),
      prisma.discussion.count(),
      prisma.post.count(),
      prisma.event.count(),
      prisma.user.count({ where: { createdAt: { gte: since7 } } }),
      prisma.user.count({ where: { createdAt: { gte: since30 } } }),
      prisma.message.count({ where: { createdAt: { gte: since7 } } }),
      prisma.report.count({ where: { resolved: false } }),
      prisma.user.count({
        where: {
          bannedAt: { not: null },
          OR: [
            { bannedUntil: null },
            { bannedUntil: { gt: new Date() } }
          ]
        }
      }),
      prisma.user.count({ where: { lastSeenAt: { gte: since24 } } }),
      prisma.user.count({ where: { lastSeenAt: { gte: since7 } } }),
      prisma.user.findMany({
        where: { createdAt: { gte: since14 } },
        select: { createdAt: true }
      })
    ])

    // Регистрации по дням за 14 дней (0 для «пустых» дней — ровный график).
    // Группируем по московскому дню (UTC+3, без переходов): сервер живёт в UTC,
    // и регистрации 00:00–03:00 МСК иначе падали в предыдущий день графика.
    const DAYS = 14
    const signups: { date: string; count: number }[] = []
    const idx = new Map<string, number>()
    for (let i = DAYS - 1; i >= 0; i--) {
      const key = dayKeyMsk(now - i * DAY)
      idx.set(key, signups.length)
      signups.push({ date: key, count: 0 })
    }
    for (const u of recentUsers) {
      const j = idx.get(dayKeyMsk(u.createdAt))
      if (j !== undefined) signups[j].count++
    }

    // Топ-5 сообществ по числу участников и топ-5 пользователей по числу сообщений.
    const [topServersRaw, topUsersRaw] = await Promise.all([
      prisma.server.findMany({
        take: 5,
        orderBy: { memberships: { _count: 'desc' } },
        select: { id: true, name: true, _count: { select: { memberships: true, channels: true } } }
      }),
      prisma.user.findMany({
        take: 5,
        orderBy: { messages: { _count: 'desc' } },
        select: { id: true, username: true, displayName: true, _count: { select: { messages: true } } }
      })
    ])

    return reply.send({
      totals: { users, servers, channels, messages, dms, discussions, posts, events },
      usersNew7,
      usersNew30,
      messages7,
      activeDay,
      activeWeek,
      bannedActive,
      reportsOpen,
      signups,
      topServers: topServersRaw.map((s) => ({
        id: s.id,
        name: s.name,
        members: s._count.memberships,
        channels: s._count.channels
      })),
      topUsers: topUsersRaw.map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        messages: u._count.messages
      }))
    })
  })

  // Живые показатели сервера для дашборда: CPU, память, диск, аптайм, онлайн.
  // Клиент опрашивает часто (раз в 1–15 с, интервал выбирает админ), поэтому на
  // каждый запрос считаются только дешёвые вещи: CPU по дельте к прошлому снимку
  // тиков, память, аптаймы и онлайн. Дисковая часть (БД, uploads/, statfs, бэкапы)
  // приходит из кеша на 30 с — она всё равно не меняется от секунды к секунде.
  app.get('/admin/system', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const [cpuPercent, memAvailable, slow] = await Promise.all([
      cpuPercentNow(),
      memAvailableBytes(),
      slowStats()
    ])
    const { dbBytes, uploads, disk, backups } = slow
    const [load1, load5, load15] = os.loadavg()
    const memTotal = os.totalmem()
    const mem = process.memoryUsage()

    return reply.send({
      cpu: {
        percent: Math.round(cpuPercent * 10) / 10,
        cores: os.cpus().length,
        load1: Math.round(load1 * 100) / 100,
        load5: Math.round(load5 * 100) / 100,
        load15: Math.round(load15 * 100) / 100
      },
      memory: { total: memTotal, available: memAvailable, used: Math.max(0, memTotal - memAvailable) },
      disk,
      storage: { dbBytes, uploadsBytes: uploads?.bytes ?? null, uploadsFiles: uploads?.files ?? null },
      backups,
      process: { rss: mem.rss, heapUsed: mem.heapUsed, uptimeSec: Math.round(process.uptime()), node: process.version },
      host: { uptimeSec: Math.round(os.uptime()), platform: process.platform, arch: process.arch, hostname: os.hostname() },
      online: getPresenceStats()
    })
  })

  // Журнал действий администраторов (последние 200)
  app.get('/admin/audit', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const actions = await prisma.adminAction.findMany({ orderBy: { createdAt: 'desc' }, take: 200 })
    return reply.send({ actions })
  })

  // Список всех сообществ платформы — для вкладки «Сообщества» в админке.
  // Нужен, чтобы выбрать официальное: экран первого входа показывает новичку именно его.
  app.get('/admin/servers', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const servers = await prisma.server.findMany({
      orderBy: [{ isOfficial: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        name: true,
        description: true,
        avatarUrl: true,
        isOfficial: true,
        createdAt: true,
        owner: { select: { id: true, username: true, displayName: true } },
        _count: { select: { memberships: true, discussions: true } }
      }
    })
    return reply.send({
      servers: servers.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        avatarUrl: s.avatarUrl,
        isOfficial: s.isOfficial,
        createdAt: s.createdAt,
        ownerName: s.owner.displayName || s.owner.username,
        memberCount: s._count.memberships,
        discussionCount: s._count.discussions
      }))
    })
  })

  // Отметить сообщество официальным (или снять отметку). Официальное сообщество
  // показывается новичкам на экране первого входа, и вступить в него можно без
  // приглашения — поэтому рычаг только у глобального администратора.
  app.post('/admin/servers/:serverId/official', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { serverId } = request.params as { serverId: string }
    const { isOfficial } = (request.body ?? {}) as { isOfficial?: boolean }
    if (typeof isOfficial !== 'boolean') return reply.code(400).send({ error: 'Нужен флаг isOfficial' })

    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { name: true } })
    if (!server) return reply.code(404).send({ error: 'Сообщество не найдено' })

    // Официальное сообщество ровно одно: иначе новичку пришлось бы объяснять, почему
    // из двух отмеченных на экране первого входа показано именно это.
    await prisma.$transaction(async (tx) => {
      if (isOfficial) {
        await tx.server.updateMany({ where: { isOfficial: true, NOT: { id: serverId } }, data: { isOfficial: false } })
      }
      await tx.server.update({ where: { id: serverId }, data: { isOfficial } })
    })
    await logAdminAction(
      user,
      isOfficial ? 'mark_official' : 'unmark_official',
      'server',
      serverId,
      '',
      server.name
    )
    return reply.send({ ok: true, isOfficial })
  })

  // Удалить пользователя со всеми его данными (только админ).
  app.delete('/admin/users/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    if (!isAdmin(user)) return reply.code(403).send({ error: 'Только для администратора' })

    const { userId } = request.params as { userId: string }
    if (userId === user.userId) return reply.code(400).send({ error: 'Нельзя удалить самого себя' })
    if (userId === DELETED_USER_ID) return reply.code(404).send({ error: 'Пользователь не найден' })

    const target = await prisma.user.findUnique({ where: { id: userId }, select: { username: true, isGlobalAdmin: true } })
    if (!target) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (isAdmin(target))
      return reply.code(400).send({ error: 'Нельзя удалить другого администратора' })

    // Порядок важен (FK): сначала его серверы (каскадом уйдут их каналы→сообщения,
    // участники, приглашения), затем его сообщения в чужих серверах (у Message.author
    // каскада нет), потом сам пользователь (его Membership уйдут каскадом).
    try {
      await revokeTarnMediaUser(userId)
    } catch (error) {
      request.log.error({ error, userId }, 'failed to revoke TarnMedia sessions before admin account deletion')
      return reply.code(503).send({ error: 'Не удалось безопасно завершить активные звонки пользователя. Повторите попытку позже.' })
    }
    disconnectUser(userId)
    // Общий контент (группы, темы, посты, события) переживает аккаунт: см.
    // lib/accountDeletion.ts. Серверы и сообщения удаляемого по-прежнему удаляются.
    await deleteAccountPreservingSharedContent(userId)
    await logAdminAction(user, 'delete_user', 'user', userId, '', target.username)
    return reply.send({ ok: true })
  })
}

import type { FastifyInstance, FastifyReply } from 'fastify'
import { timingSafeEqual } from 'node:crypto'
import { prisma } from '../lib/prisma'
import { bearerAccountRateKey, hashPassword, verifyPassword } from '../lib/auth'
import { requireActiveUser } from '../lib/requireActiveUser'

class MasterVersionConflictError extends Error {}

// Роуты ключей для сквозного шифрования лички (E2EE).
//
// Модель: у каждого пользователя пара ECDH-ключей.
//  • pubKey — открытый ключ (SPKI, base64). Лежит открыто, по нему мне шифруют сообщения.
//  • encPrivKey — мой приватный ключ (PKCS8), зашифрованный КЛИЕНТОМ на ключе из моего пароля
//    (PBKDF2). Сервер хранит только этот шифротекст и расшифровать его НЕ может.
//
// Сервер тут — лишь «справочник» открытых ключей и «сейф» для зашифрованного приватного
// (бэкап под паролем, чтобы работало на нескольких устройствах). Сами сообщения сервер
// видит только в виде шифротекста (см. socket/directMessages.ts: только корректный e2e:v1: не трогаем).

// Грубая валидация: ожидаем base64-подобную строку разумной длины (не пытаемся разобрать ключ).
function looksBase64(s: unknown, maxLen: number): s is string {
  return typeof s === 'string' && s.length > 0 && s.length <= maxLen && /^[A-Za-z0-9+/=]+$/.test(s)
}

// Живая сессия сама по себе не даёт права менять ключевой материал: токен могли
// украсть. Пароль проверяем до всех записей, в том числе до транзакции обёрток.
async function checkCurrentPassword(reply: FastifyReply, userId: string, value: unknown): Promise<boolean> {
  if (typeof value !== 'string' || !value) {
    reply.code(400).send({ error: 'Укажите текущий пароль' })
    return false
  }
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } })
  if (!account || !(await verifyPassword(value, account.passwordHash))) {
    reply.code(400).send({ error: 'Неверный текущий пароль' })
    return false
  }
  return true
}

export async function keysRoutes(app: FastifyInstance) {
  // Мутации ключевого материала требуют текущего пароля: перебор пароля по
  // украденному токену ограничиваем на аккаунт (не на IP), чтобы смена IP не
  // давала бесконечных попыток. Легитимных вызовов здесь — единицы за вход.
  const keyMutationRateLimit = {
    config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: bearerAccountRateKey } }
  }

  // Мои ключи — фронт зовёт при входе, чтобы расшифровать (unlock) приватный ключ паролем.
  app.get('/keys/me', async (request, reply) => {
    // После административного сброса bootstrap должен создать новую пару ещё до
    // обязательной смены пароля. Это доступ только к собственному ключу, не к чатам.
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const u = await prisma.user.findUnique({
      where: { id: user.userId },
      select: {
        pubKey: true,
        encPrivKey: true,
        recoveryEncPrivKey: true,
        adminRecoveryEncPrivKey: true,
        adminRecoveryCodeSealed: true,
        escrowEncPrivKey: true
      }
    })
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    // Обёртки под кодами восстановления отдаём целиком — открыть их без кода нельзя,
    // а клиенту они нужны, чтобы восстановиться (свой код пользователя и код, выданный
    // администратором, — две независимые обёртки одного ключа). Эскроу-обёртку не
    // отдаём: владельцу она бесполезна (закрытая половина только у администратора),
    // а лишний вынос ключевого материала наружу ни к чему — хватает признака.
    return reply.send({
      pubKey: u.pubKey,
      encPrivKey: u.encPrivKey,
      recoveryEncPrivKey: u.recoveryEncPrivKey,
      adminRecoveryEncPrivKey: u.adminRecoveryEncPrivKey,
      hasEscrowBackup: !!u.escrowEncPrivKey,
      // Признак, а не сам код: клиенту достаточно знать, надо ли выпускать заранее
      // выпущенный админский код при следующем входе.
      hasAdminRecoveryCode: !!u.adminRecoveryCodeSealed
    })
  })

  // Обёртки Master Key владельцу. Отдаём все, кроме эскроу: её открывает только
  // офлайн-ключ администратора, владельцу она бесполезна, а лишний вынос ключевого
  // материала наружу ни к чему.
  const OWNER_WRAPPER_KINDS = ['password', 'recovery_code', 'admin_code'] as const

  app.get('/keys/master', async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const [u, wrappers] = await Promise.all([
      prisma.user.findUnique({
        where: { id: user.userId },
        select: { mkEncPrivKey: true, mkVersion: true, pubKey: true }
      }),
      prisma.masterKeyWrapper.findMany({
        where: { userId: user.userId },
        select: { kind: true, ciphertext: true }
      })
    ])
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    return reply.send({
      mkEncPrivKey: u.mkEncPrivKey,
      mkVersion: u.mkVersion,
      pubKey: u.pubKey,
      wrappers: wrappers
        .filter((w) => (OWNER_WRAPPER_KINDS as readonly string[]).includes(w.kind))
        .map((w) => ({ kind: w.kind, ciphertext: w.ciphertext })),
      // Признак: эскроу-обёртка есть, но её содержимое владельцу не отдаём.
      hasEscrowWrapper: wrappers.some((w) => w.kind === 'escrow')
    })
  })

  // Завести или обновить Master Key. Клиент присылает готовые шифротексты — сервер
  // ни одну из этих обёрток открыть не может, у него нет ни пароля, ни кода, ни
  // закрытой половины эскроу-ключа.
  //
  // Пишется одной транзакцией: половина обёрток на аккаунте — это путь назад, которого
  // нет, но который интерфейс уже обещал.
  app.post('/keys/master', keyMutationRateLimit, async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const { mkEncPrivKey, wrappers, reset, currentPassword, expectedMkVersion } = (request.body ?? {}) as {
      mkEncPrivKey?: string
      wrappers?: { kind?: string; ciphertext?: string; sealedSecret?: string }[]
      reset?: boolean
      currentPassword?: string
      expectedMkVersion?: number
    }
    if (!(await checkCurrentPassword(reply, user.userId, currentPassword))) return
    if (
      typeof expectedMkVersion !== 'number' ||
      !Number.isSafeInteger(expectedMkVersion) ||
      expectedMkVersion < 0 ||
      expectedMkVersion > 2_147_483_647
    ) {
      return reply.code(400).send({ error: 'Некорректная версия Master Key' })
    }
    if (mkEncPrivKey !== undefined && !looksBase64(mkEncPrivKey, 4000)) {
      return reply.code(400).send({ error: 'Некорректный ключ переписки' })
    }
    if (!Array.isArray(wrappers) || wrappers.length === 0) {
      return reply.code(400).send({ error: 'Нечего сохранять' })
    }
    const ALLOWED = ['password', 'recovery_code', 'admin_code', 'escrow']
    for (const w of wrappers) {
      if (!w.kind || !ALLOWED.includes(w.kind)) return reply.code(400).send({ error: 'Неизвестный вид обёртки' })
      if (!looksBase64(w.ciphertext, 4000)) return reply.code(400).send({ error: 'Некорректная обёртка' })
      if (w.sealedSecret !== undefined && !looksBase64(w.sealedSecret, 4000)) {
        return reply.code(400).send({ error: 'Некорректный запечатанный код' })
      }
    }
    const accepted = wrappers

    // Пересборка Master Key: прежние обёртки закрывают ключ, которого больше нет, и
    // остались бы мусором в переборе openMasterChain. Сносим их той же транзакцией —
    // разрыв между удалением и записью оставил бы аккаунт вообще без путей назад.
    // Только вместе с новым mkEncPrivKey: снести обёртки, не заменив ключ, — это
    // ровно та потеря доступа, от которой всё остальное здесь и защищает.
    if (reset && mkEncPrivKey === undefined) {
      return reply.code(400).send({ error: 'Сброс обёрток допустим только вместе с новым ключом переписки' })
    }

    // Версия — compare-and-swap под ключом строки пользователя. Сначала условный
    // UPDATE, и только после него обёртки: параллельный запрос с тем же snapshot
    // получает конфликт и откатывает всё, не оставляя обёртки от двух Master Key.
    try {
      await prisma.$transaction(async (tx) => {
        const claimed = await tx.user.updateMany({
          where: { id: user.userId, mkVersion: expectedMkVersion },
          data: {
            mkVersion: { increment: 1 },
            ...(mkEncPrivKey !== undefined ? { mkEncPrivKey } : {})
          }
        })
        if (claimed.count !== 1) throw new MasterVersionConflictError()

        if (reset) {
          await tx.masterKeyWrapper.deleteMany({ where: { userId: user.userId } })
        }
        for (const w of accepted) {
          await tx.masterKeyWrapper.upsert({
            where: { userId_kind: { userId: user.userId, kind: w.kind as string } },
            create: {
              userId: user.userId,
              kind: w.kind as string,
              ciphertext: w.ciphertext as string,
              sealedSecret: w.sealedSecret ?? null
            },
            update: {
              ciphertext: w.ciphertext as string,
              ...(w.sealedSecret !== undefined ? { sealedSecret: w.sealedSecret } : {})
            }
          })
        }
      })
    } catch (error) {
      if (error instanceof MasterVersionConflictError) {
        return reply.code(409).send({ error: 'Master Key изменился на другом устройстве', code: 'master_version_conflict' })
      }
      throw error
    }
    return reply.send({ ok: true, stored: accepted.map((w) => w.kind) })
  })

  // Отставные пары ключей — всё, чем ещё можно открыть переписку, зашифрованную до
  // ротации. Отдаём обёртки целиком: открыть их без пароля или кода нельзя, а клиенту
  // они нужны, чтобы попробовать поднять старый ключ. Эскроу-обёртку не отдаём по той
  // же причине, что и в /keys/me — она бесполезна владельцу и нужна администратору.
  app.get('/keys/retired', async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const retired = await prisma.retiredKey.findMany({
      where: { userId: user.userId },
      orderBy: { retiredAt: 'desc' },
      select: {
        id: true,
        pubKey: true,
        encPrivKey: true,
        recoveryEncPrivKey: true,
        adminRecoveryEncPrivKey: true,
        retiredAt: true
      }
    })
    return reply.send({ retired })
  })

  // Резервные копии приватного ключа: обёртка на ключ администратора и/или обёртка
  // под кодом восстановления. Обе делает клиент, сервер только хранит шифротекст.
  app.post('/keys/backups', keyMutationRateLimit, async (request, reply) => {
    // Досоздание эскроу-копии идёт сразу после входа, в том числе входа по
    // временному паролю, — иначе аккаунт остался бы без возможности восстановления.
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const {
      escrowEncPrivKey,
      recoveryEncPrivKey,
      recoveryVerifier,
      recoveryMasterWrapper,
      adminRecoveryEncPrivKey,
      adminRecoveryCodeSealed,
      currentPassword
    } = (request.body ?? {}) as {
      escrowEncPrivKey?: string
      recoveryEncPrivKey?: string
      recoveryVerifier?: string
      recoveryMasterWrapper?: string
      adminRecoveryEncPrivKey?: string
      adminRecoveryCodeSealed?: string
      currentPassword?: string
    }
    if (!(await checkCurrentPassword(reply, user.userId, currentPassword))) return
    const wrappers = {
      escrowEncPrivKey,
      recoveryEncPrivKey,
      recoveryMasterWrapper,
      adminRecoveryEncPrivKey,
      adminRecoveryCodeSealed
    }
    for (const value of Object.values(wrappers)) {
      if (value !== undefined && !looksBase64(value, 4000)) {
        return reply.code(400).send({ error: 'Некорректная копия ключа' })
      }
    }
    // Отпечаток — ровно 32 байта в base64. Проверяем отдельно от обёрток: длина у него
    // фиксированная, и пропускать сюда что угодно до 4000 символов незачем.
    if (recoveryVerifier !== undefined && (!looksBase64(recoveryVerifier, 64) || recoveryVerifier.length < 40)) {
      return reply.code(400).send({ error: 'Некорректный отпечаток кода восстановления' })
    }
    if (Object.values(wrappers).every((value) => value === undefined)) {
      return reply.code(400).send({ error: 'Нечего сохранять' })
    }
    // Заранее выпущенный код и обёртка под ним осмысленны только вместе: обёртка без
    // кода никем не открывается, код без обёртки ничего не открывает.
    if ((adminRecoveryEncPrivKey === undefined) !== (adminRecoveryCodeSealed === undefined)) {
      return reply.code(400).send({ error: 'Код восстановления и обёртка под ним обязаны приходить вместе' })
    }

    const acceptEscrow = escrowEncPrivKey !== undefined
    const acceptAdminCode = adminRecoveryEncPrivKey !== undefined

    // Отпечаток осмыслен только вместе со своей обёрткой: он пускает в аккаунт по коду,
    // а код без обёртки не вернёт переписку. Разойдясь, эта пара оставила бы человека
    // с доступом, но без истории — или наоборот.
    if (recoveryVerifier !== undefined && recoveryEncPrivKey === undefined) {
      return reply.code(400).send({ error: 'Отпечаток кода приходит только вместе с обёрткой' })
    }

    const recoveryCodeHash =
      recoveryEncPrivKey === undefined
        ? undefined
        : recoveryVerifier === undefined
          ? null
          : await hashPassword(recoveryVerifier)

    // Обёртка Master Key и прямая recovery-обёртка описывают один и тот же путь
    // восстановления. Перевыпуск кода обязан заменить обе атомарно: иначе новый код
    // не откроет ключ переписки либо старый код останется рабочим пропуском в аккаунт.
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.userId },
        data: {
          ...(acceptEscrow ? { escrowEncPrivKey } : {}),
          ...(recoveryEncPrivKey !== undefined
            ? {
                recoveryEncPrivKey,
                recoveryCreatedAt: new Date(),
                // Старый отпечаток снимаем ВСЕГДА при смене обёртки, даже если нового не
                // прислали (клиент прежней версии). Иначе он открывал бы вход кодом,
                // которым уже не расшифровать переписку.
                recoveryCodeHash
              }
            : {}),
          ...(acceptAdminCode
            ? { adminRecoveryEncPrivKey, adminRecoveryCodeSealed, adminRecoveryIssuedAt: new Date() }
            : {})
        }
      })
      if (recoveryMasterWrapper !== undefined) {
        await tx.masterKeyWrapper.upsert({
          where: { userId_kind: { userId: user.userId, kind: 'recovery_code' } },
          create: { userId: user.userId, kind: 'recovery_code', ciphertext: recoveryMasterWrapper, sealedSecret: null },
          update: { ciphertext: recoveryMasterWrapper, sealedSecret: null }
        })
      } else if (recoveryEncPrivKey !== undefined) {
        // Старая обёртка закрывает прежний код/ключ. Без новой она стала бы мусором,
        // который клиент всё ещё пробовал бы открывать после перевыпуска кода.
        await tx.masterKeyWrapper.deleteMany({ where: { userId: user.userId, kind: 'recovery_code' } })
      }
    })
    return reply.send({ ok: true, escrowStored: acceptEscrow })
  })

  // Отказа от восстановления администратором здесь больше нет намеренно. Прежний
  // /keys/escrow-opt-out снимал ОДНУ копию из четырёх (escrowEncPrivKey), оставляя
  // нетронутыми выданный админский код с его запечатанной копией, обёртки Master Key
  // видов escrow и admin_code и те же копии в архивных парах, — то есть обещал
  // приватность, которой не давал. Обещание, которое код не выполняет, хуже честного
  // отказа: теперь возможность восстановления оператором прямо описана в политике
  // приватности, и выключить её нельзя.

  // Первичная инициализация пары ключей. Ставим ТОЛЬКО если ключа ещё нет — повторная
  // отправка не перезатирает существующий (иначе ротация ключа осиротила бы старую переписку).
  app.post('/keys/init', keyMutationRateLimit, async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const { pubKey, encPrivKey, currentPassword } = (request.body ?? {}) as {
      pubKey?: string
      encPrivKey?: string
      currentPassword?: string
    }
    if (!(await checkCurrentPassword(reply, user.userId, currentPassword))) return
    if (!looksBase64(pubKey, 500) || !looksBase64(encPrivKey, 4000))
      return reply.code(400).send({ error: 'Некорректные ключи' })

    // Условие в UPDATE — последняя линия защиты от гонки двух устройств. Проверка
    // «сначала прочитать, потом записать» позволяла обоим считать ключ новым и
    // перезаписать пару друг друга; проигравший обязан получить уже сохранённую.
    const claimed = await prisma.user.updateMany({
      where: { id: user.userId, pubKey: null },
      data: { pubKey, encPrivKey }
    })
    if (claimed.count === 0) {
      const existing = await prisma.user.findUnique({
        where: { id: user.userId },
        select: { pubKey: true, encPrivKey: true }
      })
      return reply.send({ pubKey: existing?.pubKey, encPrivKey: existing?.encPrivKey, created: false })
    }
    return reply.send({ pubKey, encPrivKey, created: true })
  })

  // Пере-шифровать приватный ключ под новым паролем (при смене пароля). pubKey не меняется —
  // вся прежняя переписка остаётся читаемой. Клиент шлёт уже зашифрованный новым паролём ключ.
  app.post('/keys/rewrap', keyMutationRateLimit, async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { encPrivKey, currentPassword } = (request.body ?? {}) as { encPrivKey?: string; currentPassword?: string }
    if (!(await checkCurrentPassword(reply, user.userId, currentPassword))) return
    if (!looksBase64(encPrivKey, 4000)) return reply.code(400).send({ error: 'Некорректный ключ' })
    const existing = await prisma.user.findUnique({ where: { id: user.userId }, select: { pubKey: true } })
    if (!existing?.pubKey) return reply.code(400).send({ error: 'Ключи ещё не созданы' })
    await prisma.user.update({ where: { id: user.userId }, data: { encPrivKey } })
    return reply.send({ ok: true })
  })

  // Секретные чаты: отдельная пара ключей, которой нет в цепочке Master Key.
  // SMK не оборачивается ни паролем, ни escrow, ни admin_code; бэкап открывается
  // только отдельным кодом восстановления, которого сервер не видит.
  const SECRET_BACKUP_FIELDS = ['salt', 'iv', 'ciphertext', 'verifier'] as const

  function secretBackupFrom(body: unknown): { salt: string; iv: string; ciphertext: string; verifier: string } | null {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null
    const value = body as Record<string, unknown>
    if (Object.keys(value).some((key) => !(SECRET_BACKUP_FIELDS as readonly string[]).includes(key))) return null
    if (
      !looksBase64(value.salt, 64) ||
      !looksBase64(value.iv, 32) ||
      !looksBase64(value.ciphertext, 4000) ||
      !looksBase64(value.verifier, 64)
    ) {
      return null
    }
    return { salt: value.salt, iv: value.iv, ciphertext: value.ciphertext, verifier: value.verifier }
  }

  function sameSecretVerifier(a: string, b: string): boolean {
    const left = Buffer.from(a, 'base64')
    const right = Buffer.from(b, 'base64')
    return left.length === right.length && timingSafeEqual(left, right)
  }

  app.get('/keys/secret', async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const u = await prisma.user.findUnique({
      where: { id: user.userId },
      select: {
        secretPubKey: true,
        secretEncPrivKey: true,
        secretKeyVersion: true,
        secretKeyBackup: { select: { salt: true, iv: true, ciphertext: true, updatedAt: true } }
      }
    })
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    return reply.send({
      pubKey: u.secretPubKey,
      encPrivKey: u.secretEncPrivKey,
      keyVersion: u.secretKeyVersion,
      backup: u.secretKeyBackup
    })
  })

  app.post('/keys/secret', keyMutationRateLimit, async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const body = (request.body ?? {}) as Record<string, unknown>
    const allowed = ['pubKey', 'encPrivKey', 'backup', 'currentPassword']
    if (Object.keys(body).some((key) => !allowed.includes(key))) {
      return reply.code(400).send({ error: 'Неизвестное поле в ключе секретных чатов' })
    }
    if (!(await checkCurrentPassword(reply, user.userId, body.currentPassword))) return
    const { pubKey, encPrivKey } = body
    if (!looksBase64(pubKey, 500) || !looksBase64(encPrivKey, 4000)) {
      return reply.code(400).send({ error: 'Некорректный ключ секретных чатов' })
    }
    const backup = secretBackupFrom(body.backup)
    if (!backup) return reply.code(400).send({ error: 'Некорректный бэкап ключа секретных чатов' })

    // Ключ и его бэкап — одна неделимая операция, а отсутствие secretPubKey —
    // право на первичную инициализацию. claim внутри транзакции не даёт второму
    // устройству перезаписать ключ или бэкап после гонки.
    const claimed = await prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: user.userId, secretPubKey: null },
        data: { secretPubKey: pubKey, secretEncPrivKey: encPrivKey, secretKeyVersion: 1 }
      })
      if (result.count !== 1) return false
      await tx.secretKeyBackup.upsert({
        where: { userId: user.userId },
        create: { userId: user.userId, ...backup },
        update: backup
      })
      return true
    })
    if (!claimed) {
      return reply.code(409).send({ error: 'Ключ секретных чатов уже создан', code: 'secret_key_exists' })
    }
    return reply.send({ ok: true, keyVersion: 1 })
  })

  // Перевыпуск бэкапа: SMK и пара ключей не меняются, новый код восстановления
  // просто заново шифрует ту же копию. Старый код после этого не работает.
  app.put('/keys/secret/backup', keyMutationRateLimit, async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const backup = secretBackupFrom((request.body ?? {}) as Record<string, unknown>)
    if (!backup) return reply.code(400).send({ error: 'Некорректный бэкап ключа секретных чатов' })
    const existing = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { secretPubKey: true }
    })
    if (!existing?.secretPubKey) return reply.code(400).send({ error: 'Секретный ключ ещё не создан' })
    const stored = await prisma.secretKeyBackup.findUnique({
      where: { userId: user.userId },
      select: { verifier: true }
    })
    if (!stored) return reply.code(400).send({ error: 'Бэкап секретного ключа ещё не создан' })
    if (!sameSecretVerifier(stored.verifier, backup.verifier)) {
      return reply.code(403).send({ error: 'Перевыпуск бэкапа доступен только владельцу ключа' })
    }
    await prisma.secretKeyBackup.upsert({
      where: { userId: user.userId },
      create: { userId: user.userId, ...backup },
      update: backup
    })
    return reply.send({ ok: true })
  })

  // Открытый ключ другого пользователя — нужен, чтобы зашифровать сообщение ему/расшифровать его.
  //
  // retiredPubKeys — его ПРЕЖНИЕ открытые ключи. Без них переписка, отправленная до того,
  // как собеседник сменил пару, не читается ни у кого: она зашифрована общим секретом с
  // мёртвым открытым ключом, и знать его больше негде. Отдавать открытые ключи безопасно —
  // они открытые по построению; приватную половину архива тут не отдаём никогда.
  app.get('/keys/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { pubKey: true, secretPubKey: true } })
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    const retired = await prisma.retiredKey.findMany({
      where: { userId },
      orderBy: { retiredAt: 'desc' },
      // Потолок на архив в ответе: у ротациями-напичканного аккаунта список
      // растёт линейно, а на ответе его тащит каждый decryptList (L7, аудит 2026-11-29).
      take: 50,
      select: { pubKey: true }
    })
    return reply.send({ pubKey: u.pubKey, secretPubKey: u.secretPubKey, retiredPubKeys: retired.map((r) => r.pubKey) })
  })
}

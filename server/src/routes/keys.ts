import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { requireActiveUser } from '../lib/requireActiveUser'

// Роуты ключей для сквозного шифрования лички (E2EE).
//
// Модель: у каждого пользователя пара ECDH-ключей.
//  • pubKey — открытый ключ (SPKI, base64). Лежит открыто, по нему мне шифруют сообщения.
//  • encPrivKey — мой приватный ключ (PKCS8), зашифрованный КЛИЕНТОМ на ключе из моего пароля
//    (PBKDF2). Сервер хранит только этот шифротекст и расшифровать его НЕ может.
//
// Сервер тут — лишь «справочник» открытых ключей и «сейф» для зашифрованного приватного
// (бэкап под паролем, чтобы работало на нескольких устройствах). Сами сообщения сервер
// видит только в виде шифротекста (см. socket/directMessages.ts: контент с префиксом e2e: не трогаем).

// Грубая валидация: ожидаем base64-подобную строку разумной длины (не пытаемся разобрать ключ).
function looksBase64(s: unknown, maxLen: number): s is string {
  return typeof s === 'string' && s.length > 0 && s.length <= maxLen && /^[A-Za-z0-9+/=]+$/.test(s)
}

export async function keysRoutes(app: FastifyInstance) {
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
        escrowEncPrivKey: true,
        escrowOptOutAt: true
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
      hasAdminRecoveryCode: !!u.adminRecoveryCodeSealed,
      escrowOptOut: !!u.escrowOptOutAt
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
  app.post('/keys/master', async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const { mkEncPrivKey, wrappers, reset } = (request.body ?? {}) as {
      mkEncPrivKey?: string
      wrappers?: { kind?: string; ciphertext?: string; sealedSecret?: string }[]
      reset?: boolean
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
    // Отказ от восстановления администратором распространяется и на Master Key.
    const current = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { escrowOptOutAt: true }
    })
    const accepted = wrappers.filter((w) => !(current?.escrowOptOutAt && (w.kind === 'escrow' || w.kind === 'admin_code')))

    // Пересборка Master Key: прежние обёртки закрывают ключ, которого больше нет, и
    // остались бы мусором в переборе openMasterChain. Сносим их той же транзакцией —
    // разрыв между удалением и записью оставил бы аккаунт вообще без путей назад.
    // Только вместе с новым mkEncPrivKey: снести обёртки, не заменив ключ, — это
    // ровно та потеря доступа, от которой всё остальное здесь и защищает.
    if (reset && mkEncPrivKey === undefined) {
      return reply.code(400).send({ error: 'Сброс обёрток допустим только вместе с новым ключом переписки' })
    }

    await prisma.$transaction([
      ...(reset ? [prisma.masterKeyWrapper.deleteMany({ where: { userId: user.userId } })] : []),
      ...(mkEncPrivKey !== undefined
        ? [
            prisma.user.update({
              where: { id: user.userId },
              data: { mkEncPrivKey, mkVersion: 1 }
            })
          ]
        : []),
      ...accepted.map((w) =>
        prisma.masterKeyWrapper.upsert({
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
      )
    ])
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
  app.post('/keys/backups', async (request, reply) => {
    // Досоздание эскроу-копии идёт сразу после входа, в том числе входа по
    // временному паролю, — иначе аккаунт остался бы без возможности восстановления.
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const { escrowEncPrivKey, recoveryEncPrivKey, adminRecoveryEncPrivKey, adminRecoveryCodeSealed } =
      (request.body ?? {}) as {
        escrowEncPrivKey?: string
        recoveryEncPrivKey?: string
        adminRecoveryEncPrivKey?: string
        adminRecoveryCodeSealed?: string
      }
    const wrappers = { escrowEncPrivKey, recoveryEncPrivKey, adminRecoveryEncPrivKey, adminRecoveryCodeSealed }
    for (const value of Object.values(wrappers)) {
      if (value !== undefined && !looksBase64(value, 4000)) {
        return reply.code(400).send({ error: 'Некорректная копия ключа' })
      }
    }
    if (Object.values(wrappers).every((value) => value === undefined)) {
      return reply.code(400).send({ error: 'Нечего сохранять' })
    }
    // Заранее выпущенный код и обёртка под ним осмысленны только вместе: обёртка без
    // кода никем не открывается, код без обёртки ничего не открывает.
    if ((adminRecoveryEncPrivKey === undefined) !== (adminRecoveryCodeSealed === undefined)) {
      return reply.code(400).send({ error: 'Код восстановления и обёртка под ним обязаны приходить вместе' })
    }

    const current = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { escrowOptOutAt: true }
    })
    // Отказ от восстановления администратором уважаем: копия не должна тихо
    // вернуться при следующем входе со старого устройства.
    const acceptEscrow = escrowEncPrivKey !== undefined && !current?.escrowOptOutAt

    // Заранее выпущенный админский код — часть того же размена, что и эскроу-копия:
    // отказался от восстановления администратором — значит и кода у него быть не должно.
    const acceptAdminCode = adminRecoveryEncPrivKey !== undefined && !current?.escrowOptOutAt

    await prisma.user.update({
      where: { id: user.userId },
      data: {
        ...(acceptEscrow ? { escrowEncPrivKey } : {}),
        ...(recoveryEncPrivKey !== undefined
          ? { recoveryEncPrivKey, recoveryCreatedAt: new Date() }
          : {}),
        ...(acceptAdminCode
          ? { adminRecoveryEncPrivKey, adminRecoveryCodeSealed, adminRecoveryIssuedAt: new Date() }
          : {})
      }
    })
    return reply.send({ ok: true, escrowStored: acceptEscrow })
  })

  // Отказ от восстановления администратором. Разрешаем только когда у человека уже
  // есть код восстановления: иначе он остался бы вообще без пути назад и первый же
  // забытый пароль стоил бы ему всей переписки.
  app.post('/keys/escrow-opt-out', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const u = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { recoveryEncPrivKey: true }
    })
    if (!u?.recoveryEncPrivKey) {
      return reply.code(400).send({
        error: 'Сначала создайте код восстановления — иначе доступ к переписке будет нечем вернуть',
        code: 'recovery_code_required'
      })
    }
    await prisma.user.update({
      where: { id: user.userId },
      data: { escrowEncPrivKey: null, escrowOptOutAt: new Date() }
    })
    return reply.send({ ok: true })
  })

  // Первичная инициализация пары ключей. Ставим ТОЛЬКО если ключа ещё нет — повторная
  // отправка не перезатирает существующий (иначе ротация ключа осиротила бы старую переписку).
  app.post('/keys/init', async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const { pubKey, encPrivKey } = (request.body ?? {}) as { pubKey?: string; encPrivKey?: string }
    if (!looksBase64(pubKey, 500) || !looksBase64(encPrivKey, 4000))
      return reply.code(400).send({ error: 'Некорректные ключи' })

    const existing = await prisma.user.findUnique({ where: { id: user.userId }, select: { pubKey: true } })
    if (existing?.pubKey) {
      // Уже инициализирован — возвращаем как есть (идемпотентно, без ротации).
      const u = await prisma.user.findUnique({
        where: { id: user.userId },
        select: { pubKey: true, encPrivKey: true }
      })
      return reply.send({ pubKey: u?.pubKey, encPrivKey: u?.encPrivKey, created: false })
    }
    await prisma.user.update({ where: { id: user.userId }, data: { pubKey, encPrivKey } })
    return reply.send({ pubKey, encPrivKey, created: true })
  })

  // Пере-шифровать приватный ключ под новым паролем (при смене пароля). pubKey не меняется —
  // вся прежняя переписка остаётся читаемой. Клиент шлёт уже зашифрованный новым паролём ключ.
  app.post('/keys/rewrap', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { encPrivKey } = (request.body ?? {}) as { encPrivKey?: string }
    if (!looksBase64(encPrivKey, 4000)) return reply.code(400).send({ error: 'Некорректный ключ' })
    const existing = await prisma.user.findUnique({ where: { id: user.userId }, select: { pubKey: true } })
    if (!existing?.pubKey) return reply.code(400).send({ error: 'Ключи ещё не созданы' })
    await prisma.user.update({ where: { id: user.userId }, data: { encPrivKey } })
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
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { pubKey: true } })
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    const retired = await prisma.retiredKey.findMany({
      where: { userId },
      orderBy: { retiredAt: 'desc' },
      select: { pubKey: true }
    })
    return reply.send({ pubKey: u.pubKey, retiredPubKeys: retired.map((r) => r.pubKey) })
  })
}

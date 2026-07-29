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
        escrowEncPrivKey: true,
        escrowOptOutAt: true
      }
    })
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    // Обёртку под кодом восстановления отдаём целиком — открыть её без кода нельзя,
    // а клиенту она нужна, чтобы восстановиться. Эскроу-обёртку не отдаём: владельцу
    // она бесполезна (закрытая половина только у администратора), а лишний вынос
    // ключевого материала наружу ни к чему — хватает признака, что копия есть.
    return reply.send({
      pubKey: u.pubKey,
      encPrivKey: u.encPrivKey,
      recoveryEncPrivKey: u.recoveryEncPrivKey,
      hasEscrowBackup: !!u.escrowEncPrivKey,
      escrowOptOut: !!u.escrowOptOutAt
    })
  })

  // Резервные копии приватного ключа: обёртка на ключ администратора и/или обёртка
  // под кодом восстановления. Обе делает клиент, сервер только хранит шифротекст.
  app.post('/keys/backups', async (request, reply) => {
    // Досоздание эскроу-копии идёт сразу после входа, в том числе входа по
    // временному паролю, — иначе аккаунт остался бы без возможности восстановления.
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const { escrowEncPrivKey, recoveryEncPrivKey } = (request.body ?? {}) as {
      escrowEncPrivKey?: string
      recoveryEncPrivKey?: string
    }
    if (escrowEncPrivKey !== undefined && !looksBase64(escrowEncPrivKey, 4000)) {
      return reply.code(400).send({ error: 'Некорректная копия ключа' })
    }
    if (recoveryEncPrivKey !== undefined && !looksBase64(recoveryEncPrivKey, 4000)) {
      return reply.code(400).send({ error: 'Некорректная копия ключа' })
    }
    if (escrowEncPrivKey === undefined && recoveryEncPrivKey === undefined) {
      return reply.code(400).send({ error: 'Нечего сохранять' })
    }

    const current = await prisma.user.findUnique({
      where: { id: user.userId },
      select: { escrowOptOutAt: true }
    })
    // Отказ от восстановления администратором уважаем: копия не должна тихо
    // вернуться при следующем входе со старого устройства.
    const acceptEscrow = escrowEncPrivKey !== undefined && !current?.escrowOptOutAt

    await prisma.user.update({
      where: { id: user.userId },
      data: {
        ...(acceptEscrow ? { escrowEncPrivKey } : {}),
        ...(recoveryEncPrivKey !== undefined
          ? { recoveryEncPrivKey, recoveryCreatedAt: new Date() }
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
  app.get('/keys/:userId', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { userId } = request.params as { userId: string }
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { pubKey: true } })
    if (!u) return reply.code(404).send({ error: 'Пользователь не найден' })
    return reply.send({ pubKey: u.pubKey })
  })
}

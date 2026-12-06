import type { FastifyInstance } from 'fastify'
import { randomInt } from 'crypto'
import { prisma } from '../lib/prisma'
import {
  hashPassword,
  verifyPassword,
  passwordNeedsRehash,
  signToken,
  isAdmin,
  usernameError,
  normalizeUsername,
  passwordError,
  issueMediaToken,
  renewedToken,
  usernameRateKey,
  bearerAccountRateKey
} from '../lib/auth'
import { acceptUploadUrl } from '../lib/attachment'
import { banActive, banMessage } from '../lib/ban'
import { requireActiveUser } from '../lib/requireActiveUser'
import { hasEncryptedHistory, isRotation, retirementData, rotationRefusal } from '../lib/keyRotation'
import { createSession, describeDevice, reportNewLogin, reportPasswordRecovered } from '../lib/sessions'
import { disconnectSessionSockets, disconnectUser, disconnectUserStaleSockets } from '../lib/realtime'
import { revokeTarnMediaSession, revokeTarnMediaUser } from '../lib/tarnmediaAdmin'

interface AuthBody {
  username?: string
  password?: string
  displayName?: string
  encPrivKey?: string
  pubKey?: string
  escrowEncPrivKey?: string
}

// Общий select для "текущий пользователь" — используется во всех эндпоинтах, которые
// возвращают обновлённого юзера (/me, смена ника/аватара/настроек уведомлений). Один и тот
// же набор полей везде обязателен: клиент кладёт ответ целиком поверх старого объекта
// (onUserUpdate не мёржит), так что если хоть один из этих роутов вернёт усечённый набор —
// остальные поля (например notify*) молча пропадут из состояния приложения.
const ME_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  bio: true,
  createdAt: true,
  isGuest: true,
  isGlobalAdmin: true,
  welcomeCompletedAt: true,
  mustChangePassword: true,
  notifyDm: true,
  notifyMention: true,
  notifyCall: true,
  notifyEvent: true,
  dndEnabled: true
} as const

function publicUser<T extends { isGlobalAdmin: boolean }>(user: T) {
  const { isGlobalAdmin: _isGlobalAdmin, ...safeUser } = user
  return { ...safeUser, isAdmin: isAdmin(user) }
}

function validEncryptedPrivateKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4000 && /^[A-Za-z0-9+/=]+$/.test(value)
}

// Имя занято — БЕЗ учёта регистра, точечным запросом по уникальному индексу. Раньше сюда
// вычитывались ВСЕ пользователи и сравнивались в памяти: O(N) на каждую регистрацию и
// переименование. Гонку эта проверка всё равно не закрывала — «Alice» и «alice» могли
// пройти её одновременно и обе записаться; теперь последнюю линию держит сама БД
// (уникальный индекс на usernameLower), а здесь мы лишь отвечаем понятной ошибкой.
// excludeId — для закрепления гостя: своё текущее имя не считается занятым.
async function usernameTaken(username: string, excludeId?: string): Promise<boolean> {
  const existing = await prisma.user.findUnique({
    where: { usernameLower: normalizeUsername(username) },
    select: { id: true },
  })
  return existing !== null && existing.id !== excludeId
}

// Гонка: между проверкой выше и вставкой имя мог занять кто-то ещё. Prisma отдаёт на
// это P2002 — переводим в тот же 409, что и обычная занятость, вместо 500.
function isUsernameConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: string }).code === 'P2002' &&
    JSON.stringify((error as { meta?: unknown }).meta ?? '').includes('username')
  )
}

// Логин для гостя: «гость-» + 6 символов без визуальных двойников (0/o, 1/l, i).
// Проходит usernameError (буквы/цифры/дефис, 12 символов) и почти не коллизится (~30^6),
// но занятость всё равно проверяем — как и у обычной регистрации.
const GUEST_SUFFIX_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
function generateGuestUsername(): string {
  let suffix = ''
  for (let i = 0; i < 6; i++) suffix += GUEST_SUFFIX_ALPHABET[randomInt(GUEST_SUFFIX_ALPHABET.length)]
  return `гость-${suffix}`
}

export async function authRoutes(app: FastifyInstance) {
  // JSON is untrusted at runtime; TypeScript casts do not validate its shape.
  app.addHook('preValidation', async (request, reply) => {
    if (request.body == null) return
    if (typeof request.body !== 'object' || Array.isArray(request.body)) {
      return reply.code(400).send({ error: 'Тело запроса должно быть объектом' })
    }
    const body = request.body as Record<string, unknown>
    for (const field of ['username', 'password', 'displayName', 'bio', 'currentPassword', 'newPassword',
      'recoveryVerifier', 'encPrivKey', 'pubKey', 'escrowEncPrivKey', 'umkPassword']) {
      if (body[field] !== undefined && typeof body[field] !== 'string') {
        return reply.code(400).send({ error: `Поле ${field} должно быть строкой` })
      }
    }
    if (body.url !== undefined && body.url !== null && typeof body.url !== 'string') {
      return reply.code(400).send({ error: 'Поле url должно быть строкой или null' })
    }
    for (const field of ['confirmKeyLoss', 'notifyDm', 'notifyMention', 'notifyCall', 'notifyEvent', 'dndEnabled']) {
      if (body[field] !== undefined && typeof body[field] !== 'boolean') {
        return reply.code(400).send({ error: `Поле ${field} должно быть логическим значением` })
      }
    }
  })
  // Регистрация нового пользователя. Лимит против спам-регистраций, но не такой злой,
  // как был (5 за 5 минут): счётчик тратят и неудачные попытки — занятое имя, короткий
  // пароль, — поэтому человек, промахнувшийся пару раз в форме, упирался в блокировку
  // раньше, чем успевал зарегистрироваться. Форма теперь проверяет то же самое на месте,
  // а сюда доезжают в основном осмысленные попытки.
  app.post('/auth/register', { config: { rateLimit: { max: 12, timeWindow: '10 minutes' } } }, async (request, reply) => {
    const { username, password, displayName } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })
    const uErr = usernameError(username)
    if (uErr) return reply.code(400).send({ error: uErr })
    const pErr = passwordError(password)
    if (pErr) return reply.code(400).send({ error: pErr })
    const cleanUsername = username.trim()
    const dn = (displayName ?? '').trim().slice(0, 32) || null

    if (await usernameTaken(cleanUsername)) {
      return reply.code(409).send({ error: 'Это имя уже занято' })
    }

    let user
    try {
      user = await prisma.user.create({
        data: {
          username: cleanUsername,
          usernameLower: normalizeUsername(cleanUsername),
          displayName: dn,
          passwordHash: await hashPassword(password),
        }
      })
    } catch (error) {
      if (isUsernameConflict(error)) return reply.code(409).send({ error: 'Это имя уже занято' })
      throw error
    }

    const sid = await createSession(request, user.id)
    const token = signToken({ userId: user.id, username: user.username, sessionVersion: user.sessionVersion, sid })
    return reply.code(201).send({
      token,
      // Подпись для просмотра файлов /uploads/ (в <img> нельзя передать Authorization)
      mediaToken: issueMediaToken(user.id, user.sessionVersion, sid),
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
  })

  // Гостевой вход: аккаунт без формы регистрации. Логин генерирует сервер, пароль —
  // КЛИЕНТ (случайный, пользователю не показывается): он нужен клиенту в момент входа,
  // чтобы завести ключи E2EE (bootstrapWithPassword — единственное место с паролем).
  // Пока isGuest стоит, аккаунт живёт только на токене этого устройства; «закрепление»
  // своих логина/пароля — /auth/claim ниже. Лимит тот же, что у регистрации.
  app.post('/auth/guest', { config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const { password } = (request.body ?? {}) as AuthBody
    if (!password) return reply.code(400).send({ error: 'Нет пароля' })
    const pErr = passwordError(password)
    if (pErr) return reply.code(400).send({ error: pErr })

    let username = generateGuestUsername()
    for (let attempt = 0; attempt < 5 && (await usernameTaken(username)); attempt++) {
      username = generateGuestUsername()
    }
    if (await usernameTaken(username)) return reply.code(503).send({ error: 'Не удалось создать гостя, попробуйте ещё раз' })

    const user = await prisma.user.create({
      data: {
        username,
        usernameLower: normalizeUsername(username),
        passwordHash: await hashPassword(password),
        isGuest: true,
      }
    })

    const sid = await createSession(request, user.id)
    const token = signToken({ userId: user.id, username: user.username, sessionVersion: user.sessionVersion, sid })
    return reply.code(201).send({
      token,
      mediaToken: issueMediaToken(user.id, user.sessionVersion, sid),
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        isGuest: true,
        mustChangePassword: user.mustChangePassword,
        isAdmin: isAdmin(user)
      }
    })
  })

  // «Закрепить аккаунт»: гость задаёт СВОИ логин и пароль, флаг isGuest снимается.
  // Текущий пароль не спрашиваем — гость его не знает (сгенерирован и выброшен);
  // подтверждение — живая сессия + сам флаг isGuest. Обычным аккаунтам смена логина
  // закрыта: проверка isGuest ниже это гарантирует.
  app.post('/auth/claim', { config: { rateLimit: { max: 10, timeWindow: '5 minutes', keyGenerator: bearerAccountRateKey } } }, async (request, reply) => {
    const active = await requireActiveUser(request, reply)
    if (!active) return

    const { username, password, encPrivKey, pubKey, escrowEncPrivKey } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })
    const uErr = usernameError(username)
    if (uErr) return reply.code(400).send({ error: uErr })
    const pErr = passwordError(password)
    if (pErr) return reply.code(400).send({ error: pErr })
    if (encPrivKey !== undefined && !validEncryptedPrivateKey(encPrivKey)) {
      return reply.code(400).send({ error: 'Некорректный зашифрованный ключ' })
    }
    // Как в /auth/change-password: если клиент завёл пару прямо здесь, обе её половины
    // обязаны лечь в одной операции — иначе останется открытый ключ без приватного.
    if (pubKey !== undefined && !validEncryptedPrivateKey(pubKey)) {
      return reply.code(400).send({ error: 'Некорректный открытый ключ' })
    }
    if (escrowEncPrivKey !== undefined && !validEncryptedPrivateKey(escrowEncPrivKey)) {
      return reply.code(400).send({ error: 'Некорректная копия ключа' })
    }
    const cleanUsername = username.trim()

    const user = await prisma.user.findUnique({ where: { id: active.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!user.isGuest) return reply.code(400).send({ error: 'Аккаунт уже закреплён' })

    // Регистронезависимо, как в /auth/register.
    if (await usernameTaken(cleanUsername, user.id)) {
      return reply.code(409).send({ error: 'Это имя уже занято' })
    }

    // sessionVersion++ как при смене пароля; плюс в токене лежит username — он изменился,
    // поэтому свежий токен обязателен в любом случае.
    // Закрепление гостя парой не ротирует — но если клиент всё же прислал другой
    // открытый ключ, прежняя пара обязана уехать в архив, а не исчезнуть.
    const claimRotating = isRotation(user, pubKey)
    let updated
    try {
      updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        username: cleanUsername,
        usernameLower: normalizeUsername(cleanUsername),
        passwordHash: await hashPassword(password),
        isGuest: false,
        sessionVersion: { increment: 1 },
        ...(encPrivKey ? { encPrivKey } : {}),
        ...(pubKey ? { pubKey } : {}),
        ...(escrowEncPrivKey ? { escrowEncPrivKey } : {}),
        ...(claimRotating ? retirementData(user) : {})
      },
      select: { ...ME_SELECT, sessionVersion: true }
      })
    } catch (error) {
      if (isUsernameConflict(error)) return reply.code(409).send({ error: 'Это имя уже занято' })
      throw error
    }
    disconnectUserStaleSockets(updated.id, updated.sessionVersion)
    // TarnMedia holds media connections outside Socket.IO. A new sessionVersion
    // blocks new joins at the SFU, while this control call removes peers that
    // were already connected with the old guest session.
    let mediaRevocationPending = false
    try {
      await revokeTarnMediaUser(updated.id, updated.sessionVersion)
    } catch (error) {
      mediaRevocationPending = true
      request.log.error({ error, userId: updated.id }, 'failed to revoke TarnMedia sessions after account claim')
    }
    // Новый sessionVersion обесценил токены всех устройств — их сессии больше ничего
    // не подтверждают; оставляем только свежую, выпущенную для этого устройства.
    await prisma.session.deleteMany({ where: { userId: updated.id } })
    const sid = await createSession(request, updated.id)
    const token = signToken({
      userId: updated.id,
      username: updated.username,
      sessionVersion: updated.sessionVersion,
      sid
    })
    const { sessionVersion: _sv, ...me } = updated
    return reply.send({
      token,
      mediaToken: issueMediaToken(updated.id, updated.sessionVersion, sid),
      user: publicUser(me),
      mediaRevocationPending
    })
  })

  // Вход существующего пользователя (лимит — против перебора пароля)
  app.post('/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute', hook: 'preValidation', keyGenerator: usernameRateKey } } }, async (request, reply) => {
    const { username, password } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })

    // Логин вводится РОВНО так, как заведён: регистр значим. Занятость имени при этом
    // считается без учёта регистра (usernameLower), поэтому «Alice» и «alice» — всегда
    // один и тот же аккаунт; строгое сравнение здесь лишь требует набрать имя точно,
    // а не открывает вход в чужой.
    const user = await prisma.user.findUnique({ where: { username } })
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: 'Неверное имя или пароль' })
    }
    // Забаненному вход закрыт (с причиной/сроком)
    if (banActive(user)) return reply.code(403).send({ error: banMessage(user), code: 'banned' })

    // Старый bcrypt-хэш заменяем на scrypt после успешного входа: scrypt считается
    // в threadpool и не держит основной поток. Обновление с CAS по прежнему хэшу,
    // чтобы параллельная смена пароля не была затёрта старым значением.
    if (passwordNeedsRehash(user.passwordHash)) {
      const upgraded = await hashPassword(password)
      void prisma.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash: upgraded }
      }).catch(() => {})
    }

    const sid = await createSession(request, user.id)
    // Не ждём: оповещение о входе не должно задерживать сам вход (внутри свой try/catch).
    void reportNewLogin(request, user.id, sid)
    const token = signToken({ userId: user.id, username: user.username, sessionVersion: user.sessionVersion, sid })
    return reply.send({
      token,
      // Временная recovery-сессия не получает даже подпись на /uploads/: до
      // обязательной смены пароля доступны только собственные E2EE-ключи.
      mediaToken: user.mustChangePassword ? null : issueMediaToken(user.id, user.sessionVersion, sid),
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
  })

  // Возврат доступа по коду восстановления — единственный путь назад для того, кто забыл
  // пароль. Ни почты, ни телефона у аккаунта нет (и заводить их не хотим), поэтому
  // «письмо со ссылкой» здесь невозможен в принципе: код и есть тот второй секрет.
  //
  // Что тут происходит: сервер сверяет ОТПЕЧАТОК кода (см. deriveRecoveryVerifier на
  // клиенте — сам код сюда не приходит), гасит совпавший отпечаток, ставит новый пароль
  // и рвёт все сессии. Вернуть переписку сервер не может и не пытается: её вернёт клиент,
  // открыв кодом свою обёртку ключа и перешифровав её новым паролем.
  //
  // Лимит жёстче, чем у входа: подбирать тут пробуют не пароль, а ключ от всего аккаунта.
  app.post('/auth/recover', { config: { rateLimit: { max: 5, timeWindow: '15 minutes', hook: 'preValidation', keyGenerator: usernameRateKey } } }, async (request, reply) => {
    const { username, recoveryVerifier, newPassword } = (request.body ?? {}) as {
      username?: string
      recoveryVerifier?: string
      newPassword?: string
    }
    if (!username || !recoveryVerifier || !newPassword) {
      return reply.code(400).send({ error: 'Укажи логин, код восстановления и новый пароль' })
    }
    const npErr = passwordError(newPassword)
    if (npErr) return reply.code(400).send({ error: npErr })

    // Регистр значим, как и при обычном входе (см. /auth/login).
    const user = await prisma.user.findUnique({ where: { username } })
    // Один и тот же ответ на «нет такого логина», «код не заводился» и «код не подошёл».
    // Иначе форма превратилась бы в проверку существования аккаунтов, а заодно
    // подсказывала бы, у кого код есть, а у кого нет.
    const denied = { error: 'Логин или код восстановления не подошли' }
    if (!user) return reply.code(401).send(denied)
    // Подходит и собственный код человека, и выданный администратором из эскроу-копии:
    // для владельца аккаунта это один и тот же лист бумаги, и заставлять его помнить,
    // откуда код взялся, — значит упереть его в отказ на ровном месте.
    let matchedHash: string | null = null
    let matchedOwnCode = false
    if (user.recoveryCodeHash && (await verifyPassword(recoveryVerifier, user.recoveryCodeHash))) {
      matchedHash = user.recoveryCodeHash
      matchedOwnCode = true
    } else if (user.adminRecoveryCodeHash && (await verifyPassword(recoveryVerifier, user.adminRecoveryCodeHash))) {
      matchedHash = user.adminRecoveryCodeHash
    }
    if (!matchedHash) return reply.code(401).send(denied)
    // Забаненного код не возвращает: иначе восстановление стало бы обходом блокировки.
    if (banActive(user)) return reply.code(403).send({ error: banMessage(user), code: 'banned' })

    // Гасим ТОТ ЖЕ отпечаток, который совпал, в той же атомарной записи, что меняет
    // пароль. Условие по прежнему хэшу закрывает гонку двух запросов с одним кодом:
    // только один сможет им воспользоваться. Независимый код остаётся нетронутым.
    const consumed = await prisma.user.updateMany({
      where: {
        id: user.id,
        ...(matchedOwnCode ? { recoveryCodeHash: matchedHash } : { adminRecoveryCodeHash: matchedHash })
      },
      data: {
        passwordHash: await hashPassword(newPassword),
        // Все прежние токены недействительны — в том числе у того, кто мог сидеть
        // в аккаунте, пока хозяин не мог войти.
        sessionVersion: { increment: 1 },
        // Временный пароль от администратора, если он был, больше не актуален.
        mustChangePassword: false,
        ...(matchedOwnCode ? { recoveryCodeHash: null } : { adminRecoveryCodeHash: null })
      }
    })
    if (consumed.count !== 1) return reply.code(401).send(denied)
    const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })

    let mediaRevocationPending = false
    try {
      await revokeTarnMediaUser(updated.id, updated.sessionVersion)
    } catch (error) {
      mediaRevocationPending = true
      request.log.error({ error, userId: updated.id }, 'failed to revoke TarnMedia sessions after recovery')
    }
    await prisma.session.deleteMany({ where: { userId: updated.id } })
    disconnectUserStaleSockets(updated.id, updated.sessionVersion)

    const sid = await createSession(request, updated.id)
    void reportPasswordRecovered(request, updated.id)
    const token = signToken({
      userId: updated.id,
      username: updated.username,
      sessionVersion: updated.sessionVersion,
      sid
    })
    return reply.send({
      token,
      mediaToken: issueMediaToken(updated.id, updated.sessionVersion, sid),
      mediaRevocationPending,
      user: {
        id: updated.id,
        username: updated.username,
        displayName: updated.displayName,
        avatarUrl: updated.avatarUrl,
        isGuest: updated.isGuest,
        mustChangePassword: false,
        isAdmin: isAdmin(updated)
      }
    })
  })

  // «Кто я» — фронт зовёт при старте, чтобы понять, авторизован ли пользователь
  app.get('/auth/me', async (request, reply) => {
    const user = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!user) return
    const u = await prisma.user.findUnique({
      where: { id: user.userId },
      select: ME_SELECT
    })
    if (!u) return reply.code(401).send({ error: 'Не авторизован' })
    return reply.send({
      user: publicUser(u),
      mediaToken: u.mustChangePassword ? null : issueMediaToken(user.userId, user.sessionVersion, user.sessionId),
      // Продление сессии: /auth/me клиент зовёт при каждом запуске — этого хватает, чтобы
      // заходящий хоть раз в TOKEN_TTL_DAYS никогда не вылетал на экран входа.
      renewedToken: renewedToken(request.headers.authorization, user) ?? undefined
    })
  })

  // Выйти на этом устройстве: удаляем только текущую Session. requireActiveUser
  // уже проверил токен и сессию; повторный вызов с тем же JWT получит 401.
  app.post('/auth/logout', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    let mediaRevocationPending = false
    if (user.sessionId) {
      await prisma.session.deleteMany({ where: { id: user.sessionId, userId: user.userId } })
      disconnectSessionSockets(user.sessionId)
      try {
        await revokeTarnMediaSession(user.userId, user.sessionId)
      } catch (error) {
        mediaRevocationPending = true
        request.log.error({ error, userId: user.userId, sessionId: user.sessionId }, 'failed to revoke TarnMedia session after logout')
      }
    } else {
      // Legacy JWT без sid невозможно отозвать точечно. Поднимаем версию, чтобы
      // logout не был декоративным для таких токенов.
      const updated = await prisma.user.update({
        where: { id: user.userId },
        data: { sessionVersion: { increment: 1 } },
        select: { sessionVersion: true }
      })
      disconnectUserStaleSockets(user.userId, updated.sessionVersion)
      try {
        await revokeTarnMediaUser(user.userId, updated.sessionVersion)
      } catch (error) {
        mediaRevocationPending = true
        request.log.error({ error, userId: user.userId }, 'failed to revoke TarnMedia sessions after legacy logout')
      }
    }
    return reply.send({ ok: true, mediaRevocationPending })
  })

  // Свежий медиа-токен для /uploads/ — клиент периодически обновляет его в фоне
  // (сам токен живёт 12–24 часа, см. issueMediaToken).
  app.get('/auth/media-token', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    // Долгоживущая вкладка или свёрнутое в трей приложение /auth/me повторно не зовут —
    // продлеваем и здесь, на фоновом обновлении медиа-токена.
    return reply.send({
      mediaToken: issueMediaToken(user.userId, user.sessionVersion, user.sessionId),
      renewedToken: renewedToken(request.headers.authorization, user) ?? undefined
    })
  })

  // Смена своего пароля: нужен текущий пароль (подтверждение) + новый.
  app.post('/auth/change-password', { config: { rateLimit: { max: 10, timeWindow: '5 minutes', keyGenerator: bearerAccountRateKey } } }, async (request, reply) => {
    const active = await requireActiveUser(request, reply, { allowPasswordChangeRequired: true })
    if (!active) return

    const { currentPassword, newPassword, encPrivKey, pubKey, escrowEncPrivKey, confirmKeyLoss, umkPassword } =
      (request.body ?? {}) as {
        currentPassword?: string
        newPassword?: string
        encPrivKey?: string
        pubKey?: string
        escrowEncPrivKey?: string
        confirmKeyLoss?: boolean
        umkPassword?: string
      }
    if (!currentPassword || !newPassword) return reply.code(400).send({ error: 'Укажи текущий и новый пароль' })
    const npErr = passwordError(newPassword)
    if (npErr) return reply.code(400).send({ error: npErr })
    if (encPrivKey !== undefined && !validEncryptedPrivateKey(encPrivKey)) {
      return reply.code(400).send({ error: 'Некорректный зашифрованный ключ' })
    }
    if (pubKey !== undefined && !validEncryptedPrivateKey(pubKey)) {
      return reply.code(400).send({ error: 'Некорректный открытый ключ' })
    }
    // Новая пара обязана уехать вместе со своей эскроу-копией одной операцией:
    // иначе между запросами остался бы ключ, который уже никому не восстановить.
    if (escrowEncPrivKey !== undefined && !validEncryptedPrivateKey(escrowEncPrivKey)) {
      return reply.code(400).send({ error: 'Некорректная копия ключа' })
    }
    if (umkPassword !== undefined && !validEncryptedPrivateKey(umkPassword)) {
      return reply.code(400).send({ error: 'Некорректная обёртка ключа' })
    }

    const user = await prisma.user.findUnique({ where: { id: active.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      return reply.code(400).send({ error: 'Неверный текущий пароль' })
    }
    if (user.mustChangePassword && currentPassword === newPassword) {
      return reply.code(400).send({ error: 'Новый пароль должен отличаться от временного' })
    }

    // Смена пары ключей — необратимая для прежней переписки операция. Требуем явного
    // согласия и архивируем отставную пару, чтобы ротация перестала быть уничтожением.
    const rotating = isRotation(user, pubKey)
    if (rotating && !confirmKeyLoss && (await hasEncryptedHistory(user.id))) {
      return reply.code(400).send(rotationRefusal(user))
    }

    // У аккаунта с парой ключей смена пароля ОБЯЗАНА нести с собой ключевой материал:
    // либо перешифрованный encPrivKey, либо новую обёртку Master Key. Принять голую
    // смену пароля — значит оставить обе обёртки от прежнего пароля и молча осиротить
    // всю переписку на других устройствах. Клиент это всегда присылает; отказ здесь
    // страхует от сломанной или устаревшей сборки, которая иначе тихо отберёт историю.
    if (user.pubKey && !encPrivKey && !umkPassword) {
      return reply.code(400).send({
        error:
          'Приложение не передало перешифрованный ключ переписки. Обновите приложение и повторите — иначе смена пароля закрыла бы вам доступ к личной переписке.',
        code: 'key_payload_required'
      })
    }

    // sessionVersion++ отзывает все прежде выданные токены (другие устройства); этому же
    // устройству сразу выдаём свежий токен, чтобы оно не разлогинило само себя.
    //
    // Обёртка Master Key переворачивается ЗДЕСЬ ЖЕ, одной операцией с passwordHash:
    // между двумя запросами человек остался бы с паролём, который не открывает его
    // собственный ключ. При ротации пары обёртки удаляются (см. retirementData), поэтому
    // новую под тот же ключ в этом случае не пишем.
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(newPassword),
        sessionVersion: { increment: 1 },
        mustChangePassword: false,
        ...(encPrivKey ? { encPrivKey } : {}),
        ...(pubKey ? { pubKey } : {}),
        ...(escrowEncPrivKey ? { escrowEncPrivKey } : {}),
        ...(rotating
          ? retirementData(user)
          : umkPassword
            ? {
                keyWrappers: {
                  upsert: {
                    where: { userId_kind: { userId: user.id, kind: 'password' } },
                    create: { kind: 'password', ciphertext: umkPassword },
                    update: { ciphertext: umkPassword }
                  }
                }
              }
            : {})
      },
      select: { ...ME_SELECT, sessionVersion: true }
    })
    disconnectUserStaleSockets(updated.id, updated.sessionVersion)
    // First persist the new version: the SFU validation endpoint then rejects
    // every old credential. The control command immediately closes peers that
    // were already in a call (and must not be silently ignored).
    let mediaRevocationPending = false
    try {
      await revokeTarnMediaUser(updated.id, updated.sessionVersion)
    } catch (error) {
      mediaRevocationPending = true
      request.log.error({ error, userId: updated.id }, 'failed to revoke TarnMedia sessions after password change')
    }
    // Уже открытые сокеты аутентифицированы отозванным токеном — иначе они пережили бы смену
    // пароля до конца соединения. Рвём только их (не свежие): это устройство переподключится
    // с новым токеном само (клиент пересоздаёт сокет при смене токена), остальные получат
    // разрыв и уйдут на экран входа при следующей проверке сессии.
    // Смена пароля — способ выгнать всех: старые сессии больше ничего не подтверждают,
    // в списке устройств должно остаться только текущее.
    await prisma.session.deleteMany({ where: { userId: updated.id } })
    const sid = await createSession(request, updated.id)
    const token = signToken({
      userId: updated.id,
      username: updated.username,
      sessionVersion: updated.sessionVersion,
      sid
    })
    // Свежий медиа-токен: старый привязан к прежнему sessionVersion и картинки /uploads/
    // перестали бы открываться до следующего /auth/me
    const { sessionVersion: _sv, ...me } = updated
    return reply.send({
      ok: true,
      token,
      mediaToken: issueMediaToken(updated.id, updated.sessionVersion, sid),
      user: publicUser(me),
      mediaRevocationPending
    })
  })

  // Сменить ник для отображения (логин не меняется)
  app.post('/auth/display-name', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { displayName } = (request.body ?? {}) as { displayName?: string }
    const dn = (displayName ?? '').trim().slice(0, 32) || null
    const u = await prisma.user.update({
      where: { id: user.userId },
      data: { displayName: dn },
      select: ME_SELECT
    })
    return reply.send({ user: publicUser(u) })
  })

  // «О себе» в карточке профиля. Ограничение длины дублирует @db.VarChar(300) в схеме —
  // без обрезки здесь длинный текст ронял бы запрос ошибкой БД, а не понятным ответом.
  app.post('/auth/bio', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { bio } = (request.body ?? {}) as { bio?: string }
    const value = (bio ?? '').trim().slice(0, 300) || null
    const u = await prisma.user.update({
      where: { id: user.userId },
      data: { bio: value },
      select: ME_SELECT
    })
    return reply.send({ user: publicUser(u) })
  })

  // Установить/убрать аватарку — принимает url уже загруженного файла из /uploads (пусто = убрать).
  // Новый url обязан нести подпись загрузки (?u= из ответа /upload) — нельзя поставить
  // аватаркой чужой файл, узнав его адрес (аватарки видны всем вошедшим).
  app.post('/auth/avatar', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { url } = (request.body ?? {}) as { url?: string | null }
    let avatarUrl: string | null = null
    if (typeof url === 'string' && url) {
      const current = await prisma.user.findUnique({ where: { id: user.userId }, select: { avatarUrl: true } })
      avatarUrl = acceptUploadUrl(url, user.userId, current?.avatarUrl ?? null)
      if (!avatarUrl) return reply.code(400).send({ error: 'Недопустимый адрес картинки' })
    }
    const u = await prisma.user.update({
      where: { id: user.userId },
      data: { avatarUrl },
      select: ME_SELECT
    })
    return reply.send({ user: publicUser(u) })
  })

  // Настройки push-уведомлений по категориям + общий "не беспокоить" (частичное обновление —
  // можно менять один тоггл за раз, не пересылая остальные).
  app.post('/auth/notification-prefs', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { notifyDm, notifyMention, notifyCall, notifyEvent, dndEnabled } = (request.body ?? {}) as {
      notifyDm?: boolean
      notifyMention?: boolean
      notifyCall?: boolean
      notifyEvent?: boolean
      dndEnabled?: boolean
    }
    const data: Record<string, boolean> = {}
    if (typeof notifyDm === 'boolean') data.notifyDm = notifyDm
    if (typeof notifyMention === 'boolean') data.notifyMention = notifyMention
    if (typeof notifyCall === 'boolean') data.notifyCall = notifyCall
    if (typeof notifyEvent === 'boolean') data.notifyEvent = notifyEvent
    if (typeof dndEnabled === 'boolean') data.dndEnabled = dndEnabled
    const u = await prisma.user.update({ where: { id: user.userId }, data, select: ME_SELECT })
    return reply.send({ user: publicUser(u) })
  })

  // Мои активные входы (устройства). Показываем только свои — доступа к чужим нет
  // по построению: выборка идёт по userId из проверенного токена.
  app.get('/auth/sessions', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const sessions = await prisma.session.findMany({
      where: { userId: user.userId },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, createdAt: true, lastSeenAt: true, userAgent: true, ip: true }
    })
    return reply.send({
      sessions: sessions.map((s) => ({
        id: s.id,
        device: describeDevice(s.userAgent),
        ip: s.ip,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        current: s.id === user.sessionId
      }))
    })
  })

  // Завершить один вход. Сокеты этого устройства рвём сразу, иначе оно доживало бы
  // на уже открытом соединении до ближайшего HTTP-запроса.
  app.delete('/auth/sessions/:id', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const { id } = request.params as { id: string }
    const deleted = await prisma.session.deleteMany({ where: { id, userId: user.userId } })
    if (deleted.count === 0) return reply.code(404).send({ error: 'Сессия не найдена' })
    disconnectSessionSockets(id)
    let mediaRevocationPending = false
    try {
      await revokeTarnMediaSession(user.userId, id)
    } catch (error) {
      mediaRevocationPending = true
      request.log.error({ error, userId: user.userId, sessionId: id }, 'failed to revoke TarnMedia session')
    }
    return reply.send({ ok: true, mediaRevocationPending })
  })

  // «Выйти на всех других устройствах». Текущую сессию не трогаем — пользователь
  // остаётся в приложении. Токены без sid (выпущенные до появления сессий) этим
  // не отзываются: для них есть смена пароля, поднимающая sessionVersion.
  app.post('/auth/sessions/revoke-others', async (request, reply) => {
    const user = await requireActiveUser(request, reply)
    if (!user) return
    const others = await prisma.session.findMany({
      where: { userId: user.userId, ...(user.sessionId ? { id: { not: user.sessionId } } : {}) },
      select: { id: true }
    })
    await prisma.session.deleteMany({ where: { id: { in: others.map((s) => s.id) } } })
    for (const s of others) disconnectSessionSockets(s.id)
    const revocations = await Promise.allSettled(
      others.map((s) => revokeTarnMediaSession(user.userId, s.id))
    )
    const mediaRevocationPending = revocations.some((result) => result.status === 'rejected')
    if (mediaRevocationPending) {
      request.log.error({ userId: user.userId, count: revocations.filter((result) => result.status === 'rejected').length }, 'failed to revoke some TarnMedia sessions')
    }
    return reply.send({ ok: true, revoked: others.length, mediaRevocationPending })
  })

  // Удалить СВОЙ аккаунт со всеми данными (право пользователя на удаление — требование
  // магазинов приложений). Нужен текущий пароль (подтверждение). Порядок удаления как у
  // админского: сначала свои серверы (каскад уносит их каналы/сообщения/участников) и свои
  // сообщения в чужих серверах (у Message.author каскада нет), затем сам пользователь —
  // остальное (личка, дружбы, блокировки, жалобы, push-токены) уходит каскадом.
  app.post('/auth/delete', { config: { rateLimit: { max: 5, timeWindow: '5 minutes', keyGenerator: bearerAccountRateKey } } }, async (request, reply) => {
    const active = await requireActiveUser(request, reply)
    if (!active) return
    const { password } = (request.body ?? {}) as { password?: string }
    if (!password) return reply.code(400).send({ error: 'Подтвердите паролем' })

    const user = await prisma.user.findUnique({ where: { id: active.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!(await verifyPassword(password, user.passwordHash))) {
      return reply.code(400).send({ error: 'Неверный пароль' })
    }
    // Глобальную роль нельзя случайно снять удалением собственной учётной записи.
    // Сначала её должен отозвать оператор через обслуживающий скрипт по User.id.
    if (active.isGlobalAdmin) {
      return reply.code(403).send({ error: 'Глобальный администратор не может удалить свой аккаунт' })
    }

    // A deleted account must not retain an already established SFU connection,
    // so peers are evicted while the row still exists. Best-effort, like the ban
    // path: an unreachable control plane means either the SFU is down — and then
    // there is no peer left to evict — or it is briefly unreachable, and neither
    // justifies refusing a deletion the user is entitled to. A later reconnect is
    // blocked by the DB-backed SFU validation once the row is gone.
    try {
      await revokeTarnMediaUser(user.id)
    } catch (error) {
      request.log.error({ error, userId: user.id }, 'failed to revoke TarnMedia sessions before account deletion')
    }

    // Удалённый аккаунт не должен продолжать получать события: живые сокеты держат
    // комнаты user:/server: до истечения токена. Рвём сразу, как и админ-удаление.
    disconnectUser(user.id)

    await prisma.$transaction([
      prisma.server.deleteMany({ where: { ownerId: user.id } }),
      prisma.message.deleteMany({ where: { authorId: user.id } }),
      prisma.user.delete({ where: { id: user.id } })
    ])
    return reply.send({ ok: true })
  })
}

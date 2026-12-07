import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'crypto'

// Секрет для подписи токенов берём из .env (см. JWT_SECRET).
// В продакшне он ОБЯЗАТЕЛЕН: без него токены подписывались бы предсказуемым дефолтом,
// и кто угодно смог бы выпустить себе валидный (даже админский) токен. Падаем на старте.
if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL: JWT_SECRET не задан в production — задайте его в server/.env')
  }
  console.warn('⚠️  JWT_SECRET не задан — использую небезопасный dev-секрет (только для разработки!)')
}
const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-secret-please-change-me'
// Короткий секрет подбирается офлайн и даёт выпуск любых токенов: в production
// требуем полноценные случайные байты, как для секретов TarnMedia.
if (process.env.NODE_ENV === 'production' && Buffer.byteLength(JWT_SECRET, 'utf8') < 32) {
  throw new Error('FATAL: JWT_SECRET короче 32 байт в production — задайте длинный случайный секрет')
}

// Глобальная роль хранится в БД и привязана к неизменяемому User.id. В JWT её
// намеренно нет: request/socket сначала получает актуальное значение из БД.
// Выдача роли выполняется только обслуживающим скриптом admin:bootstrap.
export function isAdmin(user: { isGlobalAdmin: boolean } | null | undefined): boolean {
  return !!user?.isGlobalAdmin
}

// Пароли хэшируются scrypt из node:crypto: он считается в libuv threadpool, а не
// на основном потоке, поэтому даже поток логинов не останавливает сокеты и API.
// Старые bcrypt-хэши продолжают проверяться и заменяются на scrypt при успешном
// входе (см. /auth/login), так что формат мигрирует без сброса паролей.
const SCRYPT_PREFIX = 'scrypt$'
// 2^16: вдвое больше памяти и вчетверо больше CPU, чем у прежних 2^14. До 2^17
// (рекомендация OWASP) не поднимаем осознанно: проверка идёт в libuv threadpool
// (до 4 параллельных), и 4 × 128 МиБ могли уронить небольшой VPS. Формат хэша
// хранит N, старые хэши проверяются как раньше и пересчитываются при входе.
const SCRYPT_N = 65_536
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 64
// 128 * N * r = 64 МиБ плюс служебные буферы.
const SCRYPT_MAXMEM = 96 * 1024 * 1024

function scryptKey(password: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N: n, r, p, maxmem: SCRYPT_MAXMEM }, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

// Превращаем пароль в безопасный хэш (в базе храним только хэш, не сам пароль)
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await scryptKey(plain, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, SCRYPT_KEYLEN)
  return `${SCRYPT_PREFIX}${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${key.toString('base64')}`
}

// Старый bcrypt-хэш или scrypt со слабым N стоит пересчитать: после успешного
// входа сервер делает это сам (см. /auth/login).
export function passwordNeedsRehash(hash: string): boolean {
  if (!hash.startsWith(SCRYPT_PREFIX)) return true
  const n = Number(hash.slice(SCRYPT_PREFIX.length).split('$')[0])
  return !Number.isInteger(n) || n < SCRYPT_N
}

// Проверяем, что введённый пароль соответствует хэшу из базы
export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  // Предъявляемый пароль политикой не ограничен (passwordError проверяет только
  // НОВЫЕ пароли): мегабайтная строка на входе — дешёвый DoS на scrypt в
  // threadpool. Реально заданный пароль длиннее 1024 байт быть не может.
  if (Buffer.byteLength(plain, 'utf8') > 1024) return false
  if (hash.startsWith(SCRYPT_PREFIX)) {
    const parts = hash.slice(SCRYPT_PREFIX.length).split('$')
    if (parts.length !== 5) return false
    const [nRaw, rRaw, pRaw, saltB64, keyB64] = parts
    const n = Number(nRaw)
    const r = Number(rRaw)
    const p = Number(pRaw)
    // Границы защищают от подсунутого хэша с N=2^30, который занял бы память процесса.
    if (!Number.isInteger(n) || n < 1024 || n > 1_048_576) return false
    if (!Number.isInteger(r) || r < 1 || r > 32) return false
    if (!Number.isInteger(p) || p < 1 || p > 16) return false
    const salt = Buffer.from(saltB64, 'base64')
    const expected = Buffer.from(keyB64, 'base64')
    if (salt.length < 8 || expected.length < 16) return false
    const key = await scryptKey(plain, salt, n, r, p, expected.length)
    return key.length === expected.length && timingSafeEqual(key, expected)
  }
  // Хэши, выпущенные до перехода на scrypt. compare не бросает на мусоре — вернёт false.
  try {
    return await bcrypt.compare(plain, hash)
  } catch {
    return false
  }
}

export interface TokenPayload {
  userId: string
  username: string
  sessionVersion?: number
  // Идентификатор сессии (устройства). Появился позже sessionVersion, поэтому опционален:
  // токены, выпущенные до него, дорабатывают свой срок без привязки к строке Session.
  sid?: string
  exp?: number // unix-секунды; заполняет jwt.verify
  iat?: number // unix-секунды, момент выпуска; тоже от jwt.verify — по нему решаем, пора ли продлевать
}

// Срок жизни токена — это срок БЕЗДЕЙСТВИЯ, а не сессии: пока человек заходит в приложение,
// токен продлевается (renewedToken ниже). Раньше токен жил 7 дней без продления, и каждого
// выкидывало на вход раз в неделю, а гость — у него пароля нет вовсе — терял аккаунт навсегда.
export const TOKEN_TTL_DAYS = 30
// Продлеваем не чаще раза в сутки: свежий токен на каждом запросе — лишняя запись в хранилище
// клиента без всякой пользы.
const TOKEN_RENEW_AFTER_MS = 24 * 60 * 60 * 1000

// Выдаём токен — клиент будет слать его с каждым запросом. Поля перечислены явно: payload
// может прийти из jwt.verify, а его exp/iat конфликтуют с expiresIn.
export function signToken(payload: TokenPayload): string {
  const { userId, username, sessionVersion, sid } = payload
  return jwt.sign({ userId, username, sessionVersion, sid }, JWT_SECRET, { expiresIn: `${TOKEN_TTL_DAYS}d` })
}

// Продлённый токен для пользователя, уже прошедшего requireActiveUser, — или null, если
// продлевать не нужно. Продлеваем только токены с сессией-устройством: без sid токен
// нельзя было бы отозвать с другого устройства, и продлевать такой вечно нельзя. И не
// продлеваем временный пароль: он подтверждает личность лишь до смены пароля.
export function renewedToken(
  authHeader: string | undefined,
  user: { userId: string; username: string; sessionVersion: number; sessionId: string | null; mustChangePassword: boolean },
  now = Date.now()
): string | null {
  if (!user.sessionId || user.mustChangePassword) return null
  const payload = getUserFromHeader(authHeader)
  if (!payload?.iat || now - payload.iat * 1000 < TOKEN_RENEW_AFTER_MS) return null
  // Логин берём из БД, а не из старого токена: гость меняет его при закреплении аккаунта.
  return signToken({ userId: user.userId, username: user.username, sessionVersion: user.sessionVersion, sid: user.sessionId })
}

// Проверяем токен; если он невалиден/просрочен — возвращаем null.
// algorithms явно: без пина jsonwebtoken принимал бы подписи HS384/HS512 тем же
// секретом (и любой другой алгоритм, который он умеет), а выпуск у нас только
// HS256 — лишние варианты только расширяют поверхность атаки на приёмнике.
export function verifyToken(token: string): TokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as TokenPayload
  } catch {
    return null
  }
}

// Достаём пользователя из заголовка "Authorization: Bearer <token>"
export function getUserFromHeader(authHeader?: string): TokenPayload | null {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
  return token ? verifyToken(token) : null
}

// --- Ключи per-account лимитов (@fastify/rate-limit) ---
//
// Дефолтный ключ плагина — IP: с пулом адресов перебор пароля одного аккаунта
// не ограничивается ничем, кроме скорости смены IP. Для credential-роутов
// ключ строим по аккаунту, чтобы лимит держался на сам аккаунт независимо от
// адреса. Хук такого роута — 'preValidation', чтобы к моменту вызова был
// распарсен body (usernameRateKey читает из него логин).

interface RateKeyRequest {
  ip?: string
  headers?: Record<string, unknown>
  body?: unknown
}

// Ключ по логину из тела запроса (login/recover). Логин нормализуем: вход
// регистрозависим, но занятость имени — нет, и варианты регистра одного
// аккаунта должны падать в один бакет. Нет логина в теле — падаем на IP.
export function usernameRateKey(request: RateKeyRequest): string {
  const body = (request.body ?? {}) as { username?: unknown }
  if (typeof body.username === 'string' && body.username.trim()) {
    // 20 символов — максимальная допустимая длина логина: мегабайтная строка не должна
    // раздувать store ключей, а хвост за пределами валидного логина ничего не различает.
    return `login:${normalizeUsername(body.username).slice(0, 20)}`
  }
  return `ip:${request.ip ?? 'unknown'}`
}

// Ключ по аккаунту из Bearer-токена (claim/change-password/delete/ключи).
// Подпись проверяем: иначе подделка с userId жертвы выжигала бы её бакет
// (целевой lockout), а любая настоящая операция всё равно пройдёт
// requireActiveUser. Невалидный токен учитываем по IP.
export function bearerAccountRateKey(request: RateKeyRequest): string {
  const header = request.headers?.authorization
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const payload = verifyToken(header.slice(7))
    if (payload?.userId) return `account:${payload.userId}`
  }
  return `ip:${request.ip ?? 'unknown'}`
}

// ===== Подписи для приватной раздачи /uploads/ =====

function hmacSign(data: string): string {
  return createHmac('sha256', JWT_SECRET).update(data).digest('base64url')
}

// Сравнение подписей без утечки по времени; timingSafeEqual требует равных длин
function signatureMatches(actual: string, expected: string): boolean {
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

// --- Медиа-токен: авторизация запросов к /uploads/ через query-параметр ?t= ---
// <img src> не умеет слать Authorization-заголовок, поэтому право смотреть файлы
// подтверждается этой подписью. v2 привязан к sessionVersion И конкретной Session:
// завершение одного устройства немедленно обесценивает сохранённые media URL.
// Срок выровнен по 12-часовым окнам для стабильного браузерного кэша.
const MEDIA_TOKEN_WINDOW_MS = 12 * 60 * 60 * 1000

export function issueMediaToken(userId: string, sessionVersion: number, sessionId: string | null): string | null {
  if (!sessionId) return null
  // +2 окна: живёт от 12 до 24 часов в зависимости от момента выпуска
  const exp = (Math.floor(Date.now() / MEDIA_TOKEN_WINDOW_MS) + 2) * MEDIA_TOKEN_WINDOW_MS
  const sig = hmacSign(`media:v2:${userId}:${sessionVersion}:${sessionId}:${exp}`)
  return `v2.${userId}.${sessionVersion}.${sessionId}.${exp}.${sig}`
}

export function verifyMediaToken(token: string): { userId: string; sessionVersion: number; sessionId: string } | null {
  const parts = token.split('.')
  if (parts.length !== 6 || parts[0] !== 'v2') return null
  const [, userId, svRaw, sessionId, expRaw, sig] = parts
  const sessionVersion = Number(svRaw)
  const exp = Number(expRaw)
  if (!userId || !/^[A-Za-z0-9_-]{1,100}$/.test(sessionId) || !Number.isInteger(sessionVersion) || !Number.isFinite(exp)) return null
  if (exp < Date.now()) return null
  if (!signatureMatches(sig, hmacSign(`media:v2:${userId}:${sessionVersion}:${sessionId}:${exp}`))) return null
  return { userId, sessionVersion, sessionId }
}

// --- Подпись загрузки: доказательство «этот файл загрузил именно этот пользователь» ---
// /upload возвращает url вида /uploads/<имя>?u=<подпись>. Прикрепить файл к сообщению
// или поставить аватаркой можно только с этой подписью — иначе, узнав чужой URL, можно
// было бы «отмыть» доступ к нему, прикрепив к своему сообщению. Без срока годности:
// подпись бесполезна другим пользователям (привязана к userId загрузившего).
export function signUploadUrl(filename: string, userId: string): string {
  return `/uploads/${filename}?u=${hmacSign(`upload:${userId}:${filename}`)}`
}

export function verifyUploadProof(filename: string, proof: string, userId: string): boolean {
  return signatureMatches(proof, hmacSign(`upload:${userId}:${filename}`))
}

// ===== Валидация учётных данных (общая для регистрации и смены пароля) =====
// Логин — идентификатор для входа и добавления в друзья, поэтому ограничиваем длину и
// набор символов (без пробелов/управляющих/эмодзи). Красивое имя задаётся через displayName.
// Логин в том виде, в каком он лежит в User.usernameLower. По нему идут проверка
// занятости имени и поиск человека для добавления в друзья — но НЕ вход: там логин
// вводится ровно так, как заведён (см. /auth/login). Нормализация должна быть ровно
// одна на всё приложение, поэтому живёт здесь.
export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase()
}

export function usernameError(raw: string): string | null {
  const u = raw.trim()
  if (u.length < 3) return 'Имя — минимум 3 символа'
  if (u.length > 20) return 'Имя — максимум 20 символов'
  if (!/^[\p{L}\p{N}_.-]+$/u.test(u)) return 'Имя: только буквы, цифры и _ . - (без пробелов)'
  return null
}

// Пароль: минимум 10 символов и не длиннее 72 БАЙТ — bcrypt молча отбрасывает всё, что
// длиннее, поэтому честнее отказать, чем хэшировать «обрезок» и создать ложное ощущение силы.
export function passwordError(password: string): string | null {
  if (password.length < 10) return 'Пароль — минимум 10 символов'
  if (Buffer.byteLength(password, 'utf8') > 72) return 'Пароль слишком длинный (максимум 72 байта)'
  return null
}

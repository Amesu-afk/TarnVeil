import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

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

// Логины администраторов берём из .env (ADMIN_USERS, через запятую). Роль вычисляется
// от логина из подписанного токена — подделать с клиента нельзя.
const ADMIN_USERS = (process.env.ADMIN_USERS ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)

// Является ли пользователь глобальным админом (по логину)
export function isAdmin(user: { username: string } | null | undefined): boolean {
  return !!user && ADMIN_USERS.includes(user.username.toLowerCase())
}

// Превращаем пароль в безопасный хэш (в базе храним только хэш, не сам пароль)
export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10)
}

// Проверяем, что введённый пароль соответствует хэшу из базы
export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash)
}

export interface TokenPayload {
  userId: string
  username: string
  sessionVersion?: number
  exp?: number // unix-секунды; заполняет jwt.verify — в signToken его передавать нельзя (конфликт с expiresIn)
}

// Выдаём токен на 7 дней — клиент будет слать его с каждым запросом
export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' })
}

// Проверяем токен; если он невалиден/просрочен — возвращаем null
export function verifyToken(token: string): TokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as TokenPayload
  } catch {
    return null
  }
}

// Достаём пользователя из заголовка "Authorization: Bearer <token>"
export function getUserFromHeader(authHeader?: string): TokenPayload | null {
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
  return token ? verifyToken(token) : null
}

// ===== Валидация учётных данных (общая для регистрации и смены пароля) =====
// Логин — идентификатор для входа и добавления в друзья, поэтому ограничиваем длину и
// набор символов (без пробелов/управляющих/эмодзи). Красивое имя задаётся через displayName.
export function usernameError(raw: string): string | null {
  const u = raw.trim()
  if (u.length < 3) return 'Имя — минимум 3 символа'
  if (u.length > 20) return 'Имя — максимум 20 символов'
  if (!/^[\p{L}\p{N}_.-]+$/u.test(u)) return 'Имя: только буквы, цифры и _ . - (без пробелов)'
  return null
}

// Пароль: минимум 6 символов и не длиннее 72 БАЙТ — bcrypt молча отбрасывает всё, что
// длиннее, поэтому честнее отказать, чем хэшировать «обрезок» и создать ложное ощущение силы.
export function passwordError(password: string): string | null {
  if (password.length < 6) return 'Пароль — минимум 6 символов'
  if (Buffer.byteLength(password, 'utf8') > 72) return 'Пароль слишком длинный (максимум 72 байта)'
  return null
}

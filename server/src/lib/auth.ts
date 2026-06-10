import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

// Секрет для подписи токенов берём из .env (см. JWT_SECRET)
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

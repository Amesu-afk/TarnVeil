import type { FastifyReply, FastifyRequest } from 'fastify'
import { prisma } from './prisma'
import { getUserFromHeader } from './auth'
import { banActive, banMessage } from './ban'

// Пользователь, прошедший полную проверку: подпись токена, существование в БД,
// актуальность сессии (sessionVersion) и отсутствие активного бана.
export interface ActiveUser {
  userId: string
  username: string
  isGlobalAdmin: boolean
  sessionVersion: number
  bannedAt: Date | null
  bannedUntil: Date | null
  bannedReason: string | null
}

// Единая замена для "getUserFromHeader + вручную вернуть 401" во всех роутах.
// Помимо подписи токена проверяет в БД, что пользователь существует, его сессия
// не отозвана (бан/смена пароля увеличивают sessionVersion) и бан не активен.
// При неудаче сама отправляет ответ (401/403) и возвращает null — вызывающий
// код должен просто сделать `if (!user) return`.
export async function requireActiveUser(request: FastifyRequest, reply: FastifyReply): Promise<ActiveUser | null> {
  const payload = getUserFromHeader(request.headers.authorization)
  if (!payload) {
    reply.code(401).send({ error: 'Не авторизован' })
    return null
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: {
      id: true,
      username: true,
      isGlobalAdmin: true,
      sessionVersion: true,
      bannedAt: true,
      bannedUntil: true,
      bannedReason: true
    }
  })
  if (!user) {
    reply.code(401).send({ error: 'Не авторизован' })
    return null
  }

  // Бан проверяем ДО sessionVersion: бан тоже увеличивает sessionVersion (см. admin.ts),
  // поэтому у забаненного токен всегда будет "устаревшим" — если проверять версию первой,
  // он всегда получал бы обезличенный 401 вместо содержательного 403 с причиной/сроком.
  if (banActive(user)) {
    reply.code(403).send({ error: banMessage(user), code: 'banned' })
    return null
  }

  // Токены, выпущенные до введения sessionVersion, не несут этот claim — трактуем как 0,
  // иначе все, кто уже залогинен на проде, разом получили бы 401 при деплое.
  if ((payload.sessionVersion ?? 0) !== user.sessionVersion) {
    reply.code(401).send({ error: 'Сессия недействительна, войдите заново' })
    return null
  }

  const active: ActiveUser = {
    userId: user.id,
    username: user.username,
    isGlobalAdmin: user.isGlobalAdmin,
    sessionVersion: user.sessionVersion,
    bannedAt: user.bannedAt,
    bannedUntil: user.bannedUntil,
    bannedReason: user.bannedReason
  }
  request.user = active
  return active
}

import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import {
  hashPassword,
  verifyPassword,
  signToken,
  getUserFromHeader,
  isAdmin,
  usernameError,
  passwordError
} from '../lib/auth'
import { banActive, banMessage } from '../lib/ban'

interface AuthBody {
  username?: string
  password?: string
  displayName?: string
}

export async function authRoutes(app: FastifyInstance) {
  // Регистрация нового пользователя (строгий лимит — против спам-регистраций)
  app.post('/auth/register', { config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const { username, password, displayName } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })
    const uErr = usernameError(username)
    if (uErr) return reply.code(400).send({ error: uErr })
    const pErr = passwordError(password)
    if (pErr) return reply.code(400).send({ error: pErr })
    const cleanUsername = username.trim()
    const dn = (displayName ?? '').trim().slice(0, 32) || null

    // Имя занято — проверяем БЕЗ учёта регистра. Иначе «Amesu1» и «amesu1» были бы
    // разными записями (в SQLite уникальность регистрозависима), и кто-то мог бы
    // зарегистрировать админский логин в другом регистре и получить права —
    // isAdmin() сравнивает имя в нижнем регистре. Регистраций мало и они под rate-limit,
    // поэтому скан всех имён тут допустим (при росте — отдельная нормализованная колонка).
    const lower = cleanUsername.toLowerCase()
    const all = await prisma.user.findMany({ select: { username: true } })
    if (all.some((u) => u.username.toLowerCase() === lower)) {
      return reply.code(409).send({ error: 'Это имя уже занято' })
    }

    const user = await prisma.user.create({
      data: { username: cleanUsername, displayName: dn, passwordHash: await hashPassword(password) }
    })

    const token = signToken({ userId: user.id, username: user.username })
    return reply.code(201).send({
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        isAdmin: isAdmin({ username: user.username })
      }
    })
  })

  // Вход существующего пользователя (лимит — против перебора пароля)
  app.post('/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { username, password } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })

    const user = await prisma.user.findUnique({ where: { username } })
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: 'Неверное имя или пароль' })
    }
    // Забаненному вход закрыт (с причиной/сроком)
    if (banActive(user)) return reply.code(403).send({ error: banMessage(user) })

    const token = signToken({ userId: user.id, username: user.username })
    return reply.send({
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        isAdmin: isAdmin({ username: user.username })
      }
    })
  })

  // «Кто я» — фронт зовёт при старте, чтобы понять, авторизован ли пользователь
  app.get('/auth/me', async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })
    const u = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, username: true, displayName: true, avatarUrl: true}
    })
    if (!u) return reply.code(401).send({ error: 'Не авторизован' })
    return reply.send({ user: { ...u, isAdmin: isAdmin(u) } })
  })

  // Смена своего пароля: нужен текущий пароль (подтверждение) + новый.
  app.post('/auth/change-password', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })

    const { currentPassword, newPassword } = (request.body ?? {}) as {
      currentPassword?: string
      newPassword?: string
    }
    if (!currentPassword || !newPassword) return reply.code(400).send({ error: 'Укажи текущий и новый пароль' })
    const npErr = passwordError(newPassword)
    if (npErr) return reply.code(400).send({ error: npErr })

    const user = await prisma.user.findUnique({ where: { id: payload.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!(await verifyPassword(currentPassword, user.passwordHash))) {
      return reply.code(400).send({ error: 'Неверный текущий пароль' })
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(newPassword) }
    })
    return reply.send({ ok: true })
  })

  // Сменить ник для отображения (логин не меняется)
  app.post('/auth/display-name', async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })
    const { displayName } = (request.body ?? {}) as { displayName?: string }
    const dn = (displayName ?? '').trim().slice(0, 32) || null
    const u = await prisma.user.update({
      where: { id: payload.userId },
      data: { displayName: dn },
      select: { id: true, username: true, displayName: true, avatarUrl: true}
    })
    return reply.send({ user: { ...u, isAdmin: isAdmin(u) } })
  })

  // Установить/убрать аватарку — принимает url уже загруженного файла из /uploads (пусто = убрать)
  app.post('/auth/avatar', async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })
    const { url } = (request.body ?? {}) as { url?: string | null }
    let avatarUrl: string | null = null
    if (typeof url === 'string' && url) {
      if (!url.startsWith('/uploads/')) return reply.code(400).send({ error: 'Недопустимый адрес картинки' })
      avatarUrl = url
    }
    const u = await prisma.user.update({
      where: { id: payload.userId },
      data: { avatarUrl },
      select: { id: true, username: true, displayName: true, avatarUrl: true }
    })
    return reply.send({ user: { ...u, isAdmin: isAdmin(u) } })
  })

  // Удалить СВОЙ аккаунт со всеми данными (право пользователя на удаление — требование
  // магазинов приложений). Нужен текущий пароль (подтверждение). Порядок удаления как у
  // админского: сначала свои серверы (каскад уносит их каналы/сообщения/участников) и свои
  // сообщения в чужих серверах (у Message.author каскада нет), затем сам пользователь —
  // остальное (личка, дружбы, блокировки, жалобы, push-токены) уходит каскадом.
  app.post('/auth/delete', { config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } }, async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })
    const { password } = (request.body ?? {}) as { password?: string }
    if (!password) return reply.code(400).send({ error: 'Подтвердите паролем' })

    const user = await prisma.user.findUnique({ where: { id: payload.userId } })
    if (!user) return reply.code(404).send({ error: 'Пользователь не найден' })
    if (!(await verifyPassword(password, user.passwordHash))) {
      return reply.code(400).send({ error: 'Неверный пароль' })
    }

    await prisma.$transaction([
      prisma.server.deleteMany({ where: { ownerId: user.id } }),
      prisma.message.deleteMany({ where: { authorId: user.id } }),
      prisma.user.delete({ where: { id: user.id } })
    ])
    return reply.send({ ok: true })
  })
}

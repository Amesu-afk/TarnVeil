import type { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { hashPassword, verifyPassword, signToken, getUserFromHeader, isAdmin } from '../lib/auth'

interface AuthBody {
  username?: string
  password?: string
}

// Гарантируем, что пользователь состоит в демо-сервере — чтобы сразу было что показать.
async function ensureDemoMembership(userId: string) {
  const demo = await prisma.server.findUnique({ where: { id: 'demo-server' } })
  if (!demo) return
  await prisma.membership.upsert({
    where: { userId_serverId: { userId, serverId: 'demo-server' } },
    update: {},
    create: { userId, serverId: 'demo-server' }
  })
}

export async function authRoutes(app: FastifyInstance) {
  // Регистрация нового пользователя
  app.post('/auth/register', async (request, reply) => {
    const { username, password } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })
    if (username.length < 3) return reply.code(400).send({ error: 'Имя — минимум 3 символа' })
    if (password.length < 6) return reply.code(400).send({ error: 'Пароль — минимум 6 символов' })

    const exists = await prisma.user.findUnique({ where: { username } })
    if (exists) return reply.code(409).send({ error: 'Это имя уже занято' })

    const user = await prisma.user.create({
      data: { username, passwordHash: await hashPassword(password) }
    })
    await ensureDemoMembership(user.id)

    const token = signToken({ userId: user.id, username: user.username })
    return reply.code(201).send({
      token,
      user: { id: user.id, username: user.username, isAdmin: isAdmin({ username: user.username }) }
    })
  })

  // Вход существующего пользователя
  app.post('/auth/login', async (request, reply) => {
    const { username, password } = (request.body ?? {}) as AuthBody
    if (!username || !password) return reply.code(400).send({ error: 'Укажи имя и пароль' })

    const user = await prisma.user.findUnique({ where: { username } })
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      return reply.code(401).send({ error: 'Неверное имя или пароль' })
    }
    await ensureDemoMembership(user.id)

    const token = signToken({ userId: user.id, username: user.username })
    return reply.send({
      token,
      user: { id: user.id, username: user.username, isAdmin: isAdmin({ username: user.username }) }
    })
  })

  // «Кто я» — фронт зовёт при старте, чтобы понять, авторизован ли пользователь
  app.get('/auth/me', async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })
    return reply.send({
      user: { id: payload.userId, username: payload.username, isAdmin: isAdmin(payload) }
    })
  })

  // Смена своего пароля: нужен текущий пароль (подтверждение) + новый.
  app.post('/auth/change-password', async (request, reply) => {
    const payload = getUserFromHeader(request.headers.authorization)
    if (!payload) return reply.code(401).send({ error: 'Не авторизован' })

    const { currentPassword, newPassword } = (request.body ?? {}) as {
      currentPassword?: string
      newPassword?: string
    }
    if (!currentPassword || !newPassword) return reply.code(400).send({ error: 'Укажи текущий и новый пароль' })
    if (newPassword.length < 6) return reply.code(400).send({ error: 'Новый пароль — минимум 6 символов' })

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
}
